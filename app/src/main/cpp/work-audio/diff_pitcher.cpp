#include <jni.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <random>
#include <stdexcept>
#include <string>
#include <vector>
#include "ort/onnxruntime_cxx_api.h"
#include "world/cheaptrick.h"
#include "world/common.h"
#include "world/d4c.h"
#include "world/dio.h"
#include "world/stonemask.h"
#include "world/synthesis.h"

namespace {
constexpr int rate = 24000, hop = 256, frames = 64, bands = 100;
constexpr int window = frames * hop, margin = 8 * hop, stride = window - 2 * margin;
constexpr double pi = 3.14159265358979323846;
using Samples = std::vector<double>;
using Floats = std::vector<float>;

Samples pitch(const Samples& wave, double period, Samples& times) {
    DioOption option;
    InitializeDioOption(&option);
    option.f0_floor = 65.4064;
    option.f0_ceil = 1046.502;
    option.frame_period = period;
    times.resize(GetSamplesForDIO(rate, wave.size(), period));
    Samples rough(times.size()), refined(times.size());
    Dio(wave.data(), wave.size(), rate, &option, times.data(), rough.data());
    StoneMask(wave.data(), wave.size(), rate, times.data(), rough.data(), rough.size(), refined.data());
    return refined;
}

Samples unpitch(const Samples& dry) {
    Samples times;
    auto f0 = pitch(dry, 5., times);
    CheapTrickOption spec;
    D4COption noise;
    InitializeCheapTrickOption(rate, &spec);
    InitializeD4COption(&noise);
    const int bins = spec.fft_size / 2 + 1;
    Samples spectral(f0.size()*bins), aperiodic(spectral.size());
    std::vector<double*> envelopes(f0.size()), excitation(f0.size());
    for (size_t i=0; i<f0.size(); ++i) {
        envelopes[i]=spectral.data()+i*bins;
        excitation[i]=aperiodic.data()+i*bins;
    }
    CheapTrick(dry.data(), dry.size(), rate, times.data(), f0.data(), f0.size(), &spec, envelopes.data());
    D4C(dry.data(), dry.size(), rate, times.data(), f0.data(), f0.size(), spec.fft_size, &noise, excitation.data());
    std::fill(f0.begin(),f0.end(),0.);
    Samples result(dry.size());
    Synthesis(f0.data(), f0.size(), envelopes.data(), excitation.data(), spec.fft_size, 5., rate, result.size(), result.data());
    return result;
}

double melHz(double mel) {
    return mel < 15. ? mel*200./3. : 1000.*std::exp((mel-15.)*std::log(6.4)/27.);
}

struct Features {
    ForwardRealFFT fft{};
    std::array<std::array<float,513>,bands> filters{};
    Features() {
        InitializeForwardRealFFT(1024,&fft);
        const double top=15.+27.*std::log(12.)/std::log(6.4);
        for(int m=0;m<bands;++m) {
            const double a=melHz(top*m/101), b=melHz(top*(m+1)/101), c=melHz(top*(m+2)/101);
            for(int k=0;k<513;++k) {
                double hz=k*rate/1024.;
                filters[m][k]=2./(c-a)*std::max(0.,std::min((hz-a)/(b-a),(c-hz)/(c-b)));
            }
        }
    }
    ~Features(){DestroyForwardRealFFT(&fft);}
    Floats mel(const Samples& signal, int start) {
        Floats result(frames*bands);
        for(int t=0;t<frames;++t) {
            for(int i=0;i<1024;++i) {
                int at=std::clamp(start+t*hop+i-384,0,int(signal.size())-1);
                fft.waveform[i]=signal[at]*(.5-.5*std::cos(2*pi*i/1024));
            }
            fft_execute(fft.forward_fft);
            std::array<double,513> mag{};
            for(int k=0;k<513;++k) mag[k]=std::sqrt(fft.spectrum[k][0]*fft.spectrum[k][0]+fft.spectrum[k][1]*fft.spectrum[k][1]+1e-9);
            for(int m=0;m<bands;++m) {
                double sum=0;
                for(int k=0;k<513;++k) sum+=filters[m][k]*mag[k];
                result[m*frames+t]=2*(std::clamp(std::log(std::max(1e-5,sum)),std::log(1e-5),2.5)-std::log(1e-5))/(2.5-std::log(1e-5))-1;
            }
        }
        return result;
    }
};

class Engine {
    Ort::Env env{ORT_LOGGING_LEVEL_WARNING,"Diff-Pitcher"};
    Ort::Session denoise{nullptr}, vocode{nullptr};
    Ort::MemoryInfo memory=Ort::MemoryInfo::CreateCpu(OrtArenaAllocator,OrtMemTypeDefault);
    Features features;
    std::mt19937 rng{2024};
    std::normal_distribution<float> normal;
    std::array<double,1000> alpha{};
    Ort::Value tensor(Floats& values,const std::vector<int64_t>& shape) {
        return Ort::Value::CreateTensor<float>(memory,values.data(),values.size(),shape.data(),shape.size());
    }

    Floats infer(Floats& mean,Floats& bins) {
        Floats x(mean.size());
        for(auto& v:x) v=normal(rng);
        const char* names[]={"x","mean","pitch","time"};
        const char* output[]={"output"};
        int64_t single=1;
        for(int64_t t=913;t>=0;t-=83) {
            auto time=Ort::Value::CreateTensor<int64_t>(memory,&t,1,&single,1);
            Ort::Value inputs[]={tensor(x,{1,bands,frames}),tensor(mean,{1,bands,frames}),tensor(bins,{1,frames}),std::move(time)};
            auto result=denoise.Run(Ort::RunOptions{nullptr},names,inputs,4,output,1);
            const float* pred=result[0].GetTensorData<float>();
            const double a=alpha[t], prev=t>=83?alpha[t-83]:1.;
            const double variance=(1-prev)/(1-a)*(1-a/prev);
            for(size_t i=0;i<x.size();++i) {
                double clean=std::clamp((x[i]-std::sqrt(1-a)*pred[i])/std::sqrt(a),-1.,1.);
                x[i]=std::sqrt(prev)*clean+std::sqrt(std::max(0.,1-prev-variance))*pred[i]+std::sqrt(variance)*normal(rng);
            }
        }
        for(auto& v:x) v=(std::clamp(v,-1.f,1.f)+1)*.5*(2.5-std::log(1e-5))+std::log(1e-5);
        auto mel=tensor(x,{1,bands,frames});
        const char* in[]={"mel"};
        auto result=vocode.Run(Ort::RunOptions{nullptr},in,&mel,1,output,1);
        if(result[0].GetTensorTypeAndShapeInfo().GetElementCount()!=window) throw std::runtime_error("声码器输出长度错误");
        const float* audio=result[0].GetTensorData<float>();
        return Floats(audio,audio+window);
    }
public:
    explicit Engine(const std::string& folder) {
        Ort::SessionOptions opts;
        opts.SetIntraOpNumThreads(3);
        opts.DisableCpuMemArena();
        opts.DisableMemPattern();
        denoise=Ort::Session(env,(folder+"/pitcher.onnx").c_str(),opts);
        vocode=Ort::Session(env,(folder+"/bigvgan.onnx").c_str(),opts);
        double product=1;
        for(int t=0;t<1000;++t) alpha[t]=product*=1-(.0001+t*(.02-.0001)/999);
    }
    Samples apply(const Samples& dry,const Samples& guide,double start,double speed) {
        Samples times;
        auto original=pitch(dry,1000.*hop/rate,times);
        auto reference=pitch(guide,1000.*hop/rate,times);
        auto unvoiced=unpitch(dry);
        Samples out(dry.size());
        for(int pos=0;pos<int(dry.size());pos+=stride) {
            auto mean=features.mel(unvoiced,pos-margin);
            Floats bins(frames);
            for(int t=0;t<frames;++t) {
                int frame=std::clamp((pos-margin)/hop+t,0,int(original.size())-1);
                long ref=std::lround(start*rate/hop+frame*speed);
                double hz=original[frame];
                if(hz>0 && ref>=0 && ref<long(reference.size()) && reference[ref]>0) hz=reference[ref];
                if(hz>0) bins[t]=std::clamp(std::round(1+343*std::log2(hz/65.4063913)/(49./12.)),1.,344.);
            }
            auto audio=infer(mean,bins);
            for(int j=0;j<std::min(stride,int(out.size())-pos);++j) {
                if(!std::isfinite(audio[margin+j])) throw std::runtime_error("修音模型输出无效");
                out[pos+j]=audio[margin+j];
            }
        }
        return out;
    }
};

Samples resampleInput(JNIEnv* env,jshortArray input) {
    std::vector<jshort> src(env->GetArrayLength(input));
    env->GetShortArrayRegion(input,0,src.size(),src.data());
    Samples out(std::max<size_t>(1,src.size()*160/294));
    for(size_t i=0;i<out.size();++i) {
        const double pos=i*44100./rate;
        const int base=int(pos);
        double sum=0,gain=0;
        for(int k=-11;k<=12;++k) {
            double d=pos-base-k;
            double weight=(std::abs(d)<1e-9?.54:std::sin(pi*.54*d)/(pi*d))*(.5+.5*std::cos(pi*d/12));
            sum+=weight*src[std::clamp(base+k,0,int(src.size())-1)];
            gain+=weight;
        }
        out[i]=sum/(32768.*gain);
    }
    return out;
}
void error(JNIEnv* env,const char* message){env->ThrowNew(env->FindClass("java/io/IOException"),message);}
}
extern "C" JNIEXPORT jlong JNICALL Java_remix_myplayer_karaoke_NativeWorkAudio_openPitcher(JNIEnv* env,jobject,jstring path) {
    const char* value=env->GetStringUTFChars(path,nullptr);
    if(!value) return 0;
    std::string folder(value);
    env->ReleaseStringUTFChars(path,value);
    try {return reinterpret_cast<jlong>(new Engine(folder));}
    catch(const std::exception&){error(env,"Diff-Pitcher 模型加载失败，请检查模型资源和可用内存");return 0;}
}
extern "C" JNIEXPORT void JNICALL Java_remix_myplayer_karaoke_NativeWorkAudio_closePitcher(JNIEnv*,jobject,jlong ptr){delete reinterpret_cast<Engine*>(ptr);}
extern "C" JNIEXPORT jshortArray JNICALL Java_remix_myplayer_karaoke_NativeWorkAudio_retunePitcher(JNIEnv* env,jobject,jlong ptr,jshortArray dry,jshortArray guide,jdouble start,jdouble speed) {
    try {
        auto out=reinterpret_cast<Engine*>(ptr)->apply(resampleInput(env,dry),resampleInput(env,guide),start,speed);
        std::vector<jshort> pcm(env->GetArrayLength(dry));
        for(size_t i=0;i<pcm.size();++i) {
            double at=i*rate/44100.;
            size_t a=std::min(size_t(at),out.size()-1),b=std::min(a+1,out.size()-1);
            double sample=out[a]+(out[b]-out[a])*(at-std::floor(at));
            pcm[i]=std::lround(std::clamp(sample,-1.,1.)*(sample<0?32768:32767));
        }
        auto result=env->NewShortArray(pcm.size());
        if(result)env->SetShortArrayRegion(result,0,pcm.size(),pcm.data());
        return result;
    } catch(const std::exception&) {error(env,"Diff-Pitcher 推理未完成");return nullptr;}
}
