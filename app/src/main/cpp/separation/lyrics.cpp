#include <jni.h>
#include <cstring>
#include <vector>
#include "sherpa-c-api.h"

extern "C" JNIEXPORT jlong JNICALL
Java_remix_myplayer_karaoke_KaraokeLyricDecoder_create(
    JNIEnv* env, jobject, jstring model_path, jstring tokens_path, jstring decoder_path) {
    const char* model = env->GetStringUTFChars(model_path, nullptr);
    if (!model) return 0;
    const char* tokens = env->GetStringUTFChars(tokens_path, nullptr);
    const SherpaOnnxOfflineRecognizer* recognizer = nullptr;
    const char* decoder = decoder_path ? env->GetStringUTFChars(decoder_path, nullptr) : nullptr;
    if (tokens && (!decoder_path || decoder)) {
        SherpaOnnxOfflineRecognizerConfig config{};
        config.feat_config.sample_rate = 16000;
        config.feat_config.feature_dim = 80;
        if (decoder) {
            config.model_config.whisper.encoder = model;
            config.model_config.whisper.decoder = decoder;
            config.model_config.whisper.task = "transcribe";
        } else {
            config.model_config.sense_voice.model = model;
            config.model_config.sense_voice.language = "auto";
        }
        config.model_config.tokens = tokens;
        config.model_config.provider = "cpu";
        config.model_config.num_threads = 2;
        config.decoding_method = "greedy_search";
        recognizer = SherpaOnnxCreateOfflineRecognizer(&config);
    }
    if (tokens) env->ReleaseStringUTFChars(tokens_path, tokens);
    if (decoder) env->ReleaseStringUTFChars(decoder_path, decoder);
    env->ReleaseStringUTFChars(model_path, model);
    return reinterpret_cast<jlong>(recognizer);
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_remix_myplayer_karaoke_KaraokeLyricDecoder_decode(
    JNIEnv* env, jobject, jlong handle, jfloatArray input) {
    auto recognizer = reinterpret_cast<const SherpaOnnxOfflineRecognizer*>(handle);
    const int count = env->GetArrayLength(input);
    std::vector<float> samples(count);
    env->GetFloatArrayRegion(input, 0, count, samples.data());
    if (env->ExceptionCheck()) return nullptr;
    const auto* stream = SherpaOnnxCreateOfflineStream(recognizer);
    if (!stream) return nullptr;
    SherpaOnnxAcceptWaveformOffline(stream, 16000, samples.data(), count);
    SherpaOnnxDecodeOfflineStream(recognizer, stream);
    const char* json = SherpaOnnxGetOfflineStreamResultAsJson(stream);
    jbyteArray output = nullptr;
    if (json) {
        const auto size = static_cast<jsize>(std::strlen(json));
        output = env->NewByteArray(size);
        if (output) env->SetByteArrayRegion(output, 0, size, reinterpret_cast<const jbyte*>(json));
        SherpaOnnxDestroyOfflineStreamResultJson(json);
    }
    SherpaOnnxDestroyOfflineStream(stream);
    return output;
}

extern "C" JNIEXPORT void JNICALL
Java_remix_myplayer_karaoke_KaraokeLyricDecoder_destroy(JNIEnv*, jobject, jlong handle) {
    SherpaOnnxDestroyOfflineRecognizer(reinterpret_cast<const SherpaOnnxOfflineRecognizer*>(handle));
}
