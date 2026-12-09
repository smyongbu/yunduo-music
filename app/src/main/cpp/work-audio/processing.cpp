#include <jni.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <memory>
#include <stdexcept>
#include <vector>

#include "lame.h"
#include "world/cheaptrick.h"
#include "world/d4c.h"
#include "world/dio.h"
#include "world/stonemask.h"
#include "world/synthesis.h"

namespace {
constexpr int rate = 44100;
constexpr double periodMs = 10;
constexpr double step = rate * periodMs / 1000;

struct Pitch {
    std::vector<double> time, f0;
};

Pitch measure(const std::vector<double>& signal) {
    DioOption options;
    InitializeDioOption(&options);
    options.f0_floor = 65;
    options.f0_ceil = 1000;
    options.frame_period = periodMs;
    options.speed = 2;
    const int frames = GetSamplesForDIO(rate, signal.size(), periodMs);
    Pitch pitch{std::vector<double>(frames), std::vector<double>(frames)};
    std::vector<double> raw(frames);
    Dio(signal.data(), signal.size(), rate, &options, pitch.time.data(), raw.data());
    StoneMask(signal.data(), signal.size(), rate, pitch.time.data(), raw.data(), frames, pitch.f0.data());
    return pitch;
}

std::vector<double> read(JNIEnv* env, jshortArray array) {
    std::vector<jshort> input(env->GetArrayLength(array));
    env->GetShortArrayRegion(array, 0, input.size(), input.data());
    std::vector<double> signal;
    signal.reserve(input.size());
    for (short sample : input) signal.push_back(sample / 32768.0);
    return signal;
}

std::vector<double> retune(const std::vector<double>& dry, const std::vector<double>& guide,
                           double referenceStart, double speed) {
    const auto voice = measure(dry);
    const auto reference = measure(guide);
    std::vector<double> target = voice.f0;
    std::vector<double> mix(target.size(), 0);
    for (size_t i = 0; i < target.size(); ++i) {
        const auto at = std::lround((referenceStart + voice.time[i] * speed) * 1000 / periodMs);
        if (at < 0 || at >= static_cast<long>(reference.f0.size())) continue;
        const double original = voice.f0[i], guideHz = reference.f0[at];
        if (original <= 0 || guideHz <= 0) continue;
        // Match the nearest octave to keep the singer's register.
        const double steps = std::remainder(12 * std::log2(guideHz / original), 12);
        if (std::abs(steps) < .12) continue;
        target[i] = original * std::exp2(std::clamp(steps, -5.0, 5.0) / 12);
        mix[i] = 1;
    }
    if (std::none_of(mix.begin(), mix.end(), [](double x) { return x > 0; })) return dry;

    CheapTrickOption spectral;
    InitializeCheapTrickOption(rate, &spectral);
    D4COption noise;
    InitializeD4COption(&noise);
    const int fftSize = spectral.fft_size;
    const size_t bins = fftSize / 2 + 1;
    const int frames = target.size();
    std::vector<double> spectrum(frames * bins), aperiodic(frames * bins);
    std::vector<double*> envelope(frames), noiseProfile(frames);
    for (int i = 0; i < frames; ++i) {
        envelope[i] = spectrum.data() + i * bins;
        noiseProfile[i] = aperiodic.data() + i * bins;
    }
    CheapTrick(dry.data(), dry.size(), rate, voice.time.data(), voice.f0.data(), frames, &spectral, envelope.data());
    D4C(dry.data(), dry.size(), rate, voice.time.data(), voice.f0.data(), frames, fftSize, &noise, noiseProfile.data());
    std::vector<double> output(dry.size());
    Synthesis(target.data(), frames, envelope.data(), noiseProfile.data(), fftSize, periodMs, rate, output.size(), output.data());
    for (size_t j = 0; j < output.size(); ++j) {
        const int left = std::min(static_cast<int>(j / step), frames - 1);
        const int right = std::min(left + 1, frames - 1);
        const double weight = mix[left] + (mix[right] - mix[left]) * (j / step - left);
        output[j] = std::clamp(output[j] * weight + dry[j] * (1 - weight), -1.0, 1.0);
    }
    return output;
}

struct FileCloser { void operator()(FILE* file) const { if (file) std::fclose(file); } };
using File = std::unique_ptr<FILE, FileCloser>;

File open(JNIEnv* env, jstring path, const char* mode) {
    const char* value = env->GetStringUTFChars(path, nullptr);
    if (!value) throw std::runtime_error("path");
    File file(std::fopen(value, mode));
    env->ReleaseStringUTFChars(path, value);
    if (!file) throw std::runtime_error("file");
    return file;
}

void write(FILE* output, const void* bytes, size_t length) {
    if (length && std::fwrite(bytes, 1, length, output) != length) throw std::runtime_error("write");
}

void error(JNIEnv* env, const char* message) {
    if (!env->ExceptionCheck()) env->ThrowNew(env->FindClass("java/io/IOException"), message);
}
}

extern "C" JNIEXPORT jshortArray JNICALL
Java_remix_myplayer_karaoke_NativeWorkAudio_retune(JNIEnv* env, jobject, jshortArray voice,
        jshortArray guide, jdouble referenceStart, jdouble speed) {
    try {
        auto result = retune(read(env, voice), read(env, guide), referenceStart, speed);
        std::vector<jshort> pcm;
        pcm.reserve(result.size());
        for (double sample : result) {
            if (!std::isfinite(sample)) throw std::runtime_error("pitch result");
            pcm.push_back(static_cast<jshort>(std::lround(sample * (sample < 0 ? 32768 : 32767))));
        }
        auto output = env->NewShortArray(pcm.size());
        if (output) env->SetShortArrayRegion(output, 0, pcm.size(), pcm.data());
        return output;
    } catch (...) { error(env, "无法完成离线修音"); return nullptr; }
}

extern "C" JNIEXPORT void JNICALL
Java_remix_myplayer_karaoke_NativeWorkAudio_mp3(JNIEnv* env, jobject, jstring wave, jstring target,
        jlong frames, jbyteArray tags) {
    try {
        auto input = open(env, wave, "rb");
        auto output = open(env, target, "wb");
        std::vector<jbyte> id3(env->GetArrayLength(tags));
        env->GetByteArrayRegion(tags, 0, id3.size(), id3.data());
        write(output.get(), id3.data(), id3.size());
        const long tagOffset = std::ftell(output.get());
        std::unique_ptr<lame_global_flags, decltype(&lame_close)> encoder(lame_init(), lame_close);
        if (!encoder || std::fseek(input.get(), 44, SEEK_SET)) throw std::runtime_error("init");
        lame_set_in_samplerate(encoder.get(), rate);
        lame_set_out_samplerate(encoder.get(), rate);
        lame_set_num_channels(encoder.get(), 2);
        lame_set_brate(encoder.get(), 192);
        lame_set_quality(encoder.get(), 2);
        lame_set_bWriteVbrTag(encoder.get(), 1);
        lame_set_write_id3tag_automatic(encoder.get(), 0);
        if (lame_init_params(encoder.get()) < 0) throw std::runtime_error("params");
        constexpr int block = 4096;
        short pcm[2 * block];
        unsigned char bytes[16384];
        for (long long left = frames; left > 0;) {
            const int count = std::min(static_cast<long long>(block), left);
            if (std::fread(pcm, 4, count, input.get()) != static_cast<size_t>(count)) throw std::runtime_error("PCM");
            const int size = lame_encode_buffer_interleaved(encoder.get(), pcm, count, bytes, sizeof bytes);
            if (size < 0) throw std::runtime_error("encode");
            write(output.get(), bytes, size);
            left -= count;
        }
        const int tail = lame_encode_flush(encoder.get(), bytes, sizeof bytes);
        if (tail < 0) throw std::runtime_error("flush");
        write(output.get(), bytes, tail);
        const size_t gapless = lame_get_lametag_frame(encoder.get(), bytes, sizeof bytes);
        if (gapless > sizeof bytes || std::fseek(output.get(), tagOffset, SEEK_SET)) throw std::runtime_error("length");
        write(output.get(), bytes, gapless);
        if (std::fflush(output.get())) throw std::runtime_error("flush file");
    } catch (...) { error(env, "无法生成 MP3 文件"); }
}
