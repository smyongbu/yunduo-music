#include <jni.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <stdexcept>
#include <vector>
#include "ort/onnxruntime_cxx_api.h"

namespace {
constexpr int frames = 343980;
void fail(JNIEnv* env, const char* message) {
    env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), message);
}

struct Separator {
    Ort::Env environment{ORT_LOGGING_LEVEL_WARNING, "karaoke-demucs"};
    Ort::Session session{nullptr};

    explicit Separator(const char* path) {
        Ort::SessionOptions options;
        options.SetIntraOpNumThreads(2);
        options.DisableCpuMemArena();
        options.DisableMemPattern();
        session = Ort::Session(environment, path, options);
    }

    std::array<std::vector<float>, 2> process(const std::vector<float>& stereo) {
        const int count = stereo.size() / 2;
        double sum = 0, squares = 0;
        for (int i = 0; i < count; ++i) {
            double mono = (stereo[2*i] + stereo[2*i+1]) * .5;
            sum += mono;
            squares += mono * mono;
        }
        const double mean = sum / count;
        const double deviation = std::sqrt(std::max(0., squares / count - mean * mean));
        std::array<std::vector<float>, 2> output{
            std::vector<float>(stereo.size()), std::vector<float>(stereo.size())};
        if (deviation < 1e-7) {
            output[1] = stereo;
            return output;
        }

        // Center short final blocks, as the PyTorch inference window does.
        const int offset = (frames - count) / 2;
        std::vector<float> input(2 * frames, 0);
        for (int channel = 0; channel < 2; ++channel) {
            for (int i = 0; i < count; ++i) {
                input[channel * frames + offset + i] = (stereo[2*i+channel] - mean) / deviation;
            }
        }
        const int64_t shape[] = {1, 2, frames};
        auto memory = Ort::MemoryInfo::CreateCpu(OrtDeviceAllocator, OrtMemTypeDefault);
        auto tensor = Ort::Value::CreateTensor<float>(memory, input.data(), input.size(), shape, 3);
        const char* inputs[] = {"mix"};
        const char* outputs[] = {"stems"};
        auto result = session.Run(Ort::RunOptions{nullptr}, inputs, &tensor, 1, outputs, 1);
        if (result[0].GetTensorTypeAndShapeInfo().GetShape() != std::vector<int64_t>{1,4,2,frames}) {
            throw std::runtime_error("Demucs 输出形状不匹配");
        }
        const float* samples = result[0].GetTensorData<float>();
        for (int channel = 0; channel < 2; ++channel) {
            for (int i = 0; i < count; ++i) {
                const int j = channel * frames + offset + i;
                const float vocal = samples[6 * frames + j] * deviation + mean;
                const float accompaniment = (samples[j] + samples[2 * frames + j] + samples[4 * frames + j]) * deviation + 3 * mean;
                if (!std::isfinite(vocal) || !std::isfinite(accompaniment)) {
                    throw std::runtime_error("Demucs 输出包含无效采样");
                }
                output[0][2*i+channel] = vocal;
                output[1][2*i+channel] = accompaniment;
            }
        }
        return output;
    }
};
}

extern "C" JNIEXPORT jlong JNICALL
Java_remix_myplayer_karaoke_DemucsSeparator_create(JNIEnv* env, jobject, jstring file) {
    const char* path = env->GetStringUTFChars(file, nullptr);
    if (!path) return 0;
    try {
        auto model = std::make_unique<Separator>(path);
        env->ReleaseStringUTFChars(file, path);
        return reinterpret_cast<jlong>(model.release());
    } catch (const std::exception& error) {
        env->ReleaseStringUTFChars(file, path);
        fail(env, error.what());
        return 0;
    }
}

extern "C" JNIEXPORT jobjectArray JNICALL
Java_remix_myplayer_karaoke_DemucsSeparator_process(JNIEnv* env, jobject, jlong handle, jfloatArray input) {
    const int length = env->GetArrayLength(input);
    if (!handle || length < 2 || length % 2 || length > 2 * frames) {
        fail(env, "Demucs 音频分块无效");
        return nullptr;
    }
    try {
        std::vector<float> data(length);
        env->GetFloatArrayRegion(input, 0, length, data.data());
        if (env->ExceptionCheck()) return nullptr;
        auto stems = reinterpret_cast<Separator*>(handle)->process(data);
        auto result = env->NewObjectArray(2, env->FindClass("[F"), nullptr);
        if (!result) return nullptr;
        for (int i = 0; i < 2; ++i) {
            auto samples = env->NewFloatArray(length);
            if (!samples) return nullptr;
            env->SetFloatArrayRegion(samples, 0, length, stems[i].data());
            env->SetObjectArrayElement(result, i, samples);
            env->DeleteLocalRef(samples);
        }
        return result;
    } catch (const std::exception& error) {
        fail(env, error.what());
        return nullptr;
    }
}

extern "C" JNIEXPORT void JNICALL
Java_remix_myplayer_karaoke_DemucsSeparator_destroy(JNIEnv*, jobject, jlong handle) {
    delete reinterpret_cast<Separator*>(handle);
}
