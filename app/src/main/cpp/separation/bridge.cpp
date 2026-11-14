#include <jni.h>
#include <vector>
#include <string>
#include <cmath>
#include "sherpa-c-api.h"
static void fail(JNIEnv* env,const char* text){env->ThrowNew(env->FindClass("java/lang/IllegalStateException"),text);}
extern "C" JNIEXPORT jlong JNICALL Java_remix_myplayer_karaoke_NativeSeparator_create(JNIEnv* env,jobject,jstring vocal,jstring accompaniment){
 const char* v=env->GetStringUTFChars(vocal,nullptr);const char* a=env->GetStringUTFChars(accompaniment,nullptr);
 SherpaOnnxOfflineSourceSeparationConfig config{};if(a[0]==0){config.model.uvr.model=v;}else{config.model.spleeter.vocals=v;config.model.spleeter.accompaniment=a;}config.model.num_threads=2;config.model.provider="cpu";
 auto handle=SherpaOnnxCreateOfflineSourceSeparation(&config);env->ReleaseStringUTFChars(vocal,v);env->ReleaseStringUTFChars(accompaniment,a);
 if(!handle){fail(env,"无法加载分离模型");return 0;}if(SherpaOnnxOfflineSourceSeparationGetOutputSampleRate(handle)!=44100){SherpaOnnxDestroyOfflineSourceSeparation(handle);fail(env,"模型采样率不匹配");return 0;}return reinterpret_cast<jlong>(handle);
}
extern "C" JNIEXPORT jobjectArray JNICALL Java_remix_myplayer_karaoke_NativeSeparator_process(JNIEnv* env,jobject,jlong ptr,jfloatArray input){
 if(!ptr){fail(env,"分离引擎尚未加载");return nullptr;}const int length=env->GetArrayLength(input);if(length<2||length%2){fail(env,"音频分块格式错误");return nullptr;}
 // Spleeter rounds output down to 1024 frames; pad before inference and trim after.
 const int n=length/2;const int padded=(((n<44100?44100:n)+1023)/1024)*1024;std::vector<float> interleaved(length),left(padded,0),right(padded,0);env->GetFloatArrayRegion(input,0,length,interleaved.data());for(int i=0;i<n;++i){left[i]=interleaved[2*i];right[i]=interleaved[2*i+1];}const float* channels[]={left.data(),right.data()};
 auto output=SherpaOnnxOfflineSourceSeparationProcess(reinterpret_cast<const SherpaOnnxOfflineSourceSeparation*>(ptr),channels,2,padded,44100);
 if(!output||output->num_stems!=2||output->sample_rate!=44100){if(output)SherpaOnnxDestroySourceSeparationOutput(output);fail(env,"分离模型输出异常");return nullptr;}
 auto result=env->NewObjectArray(2,env->FindClass("[F"),nullptr);
 for(int s=0;s<2;++s){const auto& stem=output->stems[s];if(stem.num_channels!=2||stem.n<n){SherpaOnnxDestroySourceSeparationOutput(output);fail(env,"分离输出声道或时长错误");return nullptr;}std::vector<float> audio(length);for(int i=0;i<n;++i){for(int c=0;c<2;++c){float x=stem.samples[c][i];if(!std::isfinite(x)){SherpaOnnxDestroySourceSeparationOutput(output);fail(env,"分离输出包含无效采样");return nullptr;}audio[2*i+c]=x;}}auto array=env->NewFloatArray(length);if(!array){SherpaOnnxDestroySourceSeparationOutput(output);return nullptr;}env->SetFloatArrayRegion(array,0,length,audio.data());env->SetObjectArrayElement(result,s,array);env->DeleteLocalRef(array);}
 SherpaOnnxDestroySourceSeparationOutput(output);return result;
}
extern "C" JNIEXPORT void JNICALL Java_remix_myplayer_karaoke_NativeSeparator_destroy(JNIEnv*,jobject,jlong ptr){if(ptr)SherpaOnnxDestroyOfflineSourceSeparation(reinterpret_cast<const SherpaOnnxOfflineSourceSeparation*>(ptr));}
