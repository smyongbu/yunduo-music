#include <jni.h>
#include <algorithm>
#include <cmath>
#include <memory>
#include <stdexcept>
#include <vector>
#include "ort/onnxruntime_cxx_api.h"

namespace {
void fail(JNIEnv* env, const char* message) {
    env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), message);
}

struct Rmvpe {
    Ort::Env environment{ORT_LOGGING_LEVEL_WARNING, "karaoke-rmvpe"};
    Ort::Session session{nullptr};

    explicit Rmvpe(const char* file) {
        Ort::SessionOptions options;
        options.SetIntraOpNumThreads(2);
        options.DisableCpuMemArena();
        options.DisableMemPattern();
        session = Ort::Session(environment, file, options);
    }

    std::vector<float> infer(std::vector<float>& audio) {
        const int64_t shape[] = {1, static_cast<int64_t>(audio.size())};
        auto memory = Ort::MemoryInfo::CreateCpu(OrtDeviceAllocator, OrtMemTypeDefault);
        auto input = Ort::Value::CreateTensor<float>(memory, audio.data(), audio.size(), shape, 2);
        const char* inputNames[] = {"audio"};
        const char* outputNames[] = {"salience"};
        auto output = session.Run(Ort::RunOptions{nullptr}, inputNames, &input, 1, outputNames, 1);
        const auto frames = audio.size() / 160 + 1;
        if (output[0].GetTensorTypeAndShapeInfo().GetShape() !=
            std::vector<int64_t>{1, static_cast<int64_t>(frames), 360}) {
            throw std::runtime_error("RMVPE output shape mismatch");
        }
        std::vector<float> hz(frames);
        const auto* salience = output[0].GetTensorData<float>();
        for (size_t i = 0; i < frames; ++i) {
            const auto* row = salience + 360 * i;
            const auto* peak = std::max_element(row, row + 360);
            if (*peak <= .03f) continue;
            const int bin = static_cast<int>(peak - row);
            double weight = 0;
            double cents = 0;
            for (int j = std::max(0, bin - 4); j <= std::min(359, bin + 4); ++j) {
                weight += row[j];
                cents += row[j] * (20 * j + 1997.3794084376191);
            }
            if (weight > 0) hz[i] = static_cast<float>(10 * std::exp2(cents / weight / 1200));
        }
        return hz;
    }
};
}

extern "C" JNIEXPORT jlong JNICALL
Java_remix_myplayer_karaoke_RmvpeReference_create(JNIEnv* env, jobject, jstring file) {
    const char* path = env->GetStringUTFChars(file, nullptr);
    if (!path) return 0;
    try {
        auto model = std::make_unique<Rmvpe>(path);
        env->ReleaseStringUTFChars(file, path);
        return reinterpret_cast<jlong>(model.release());
    } catch (const std::exception& error) {
        env->ReleaseStringUTFChars(file, path);
        fail(env, error.what());
        return 0;
    }
}

extern "C" JNIEXPORT jfloatArray JNICALL
Java_remix_myplayer_karaoke_RmvpeReference_infer(JNIEnv* env, jobject, jlong handle, jfloatArray input) {
    const jsize length = env->GetArrayLength(input);
    if (!handle || length < 1024 || length > 160000) {
        fail(env, "Invalid RMVPE audio block");
        return nullptr;
    }
    try {
        std::vector<float> audio(length);
        env->GetFloatArrayRegion(input, 0, length, audio.data());
        if (env->ExceptionCheck()) return nullptr;
        const auto hz = reinterpret_cast<Rmvpe*>(handle)->infer(audio);
        auto result = env->NewFloatArray(static_cast<jsize>(hz.size()));
        if (result) env->SetFloatArrayRegion(result, 0, static_cast<jsize>(hz.size()), hz.data());
        return result;
    } catch (const std::exception& error) {
        fail(env, error.what());
        return nullptr;
    }
}

extern "C" JNIEXPORT void JNICALL
Java_remix_myplayer_karaoke_RmvpeReference_destroy(JNIEnv*, jobject, jlong handle) {
    delete reinterpret_cast<Rmvpe*>(handle);
}
