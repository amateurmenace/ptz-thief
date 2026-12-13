// PTZ Thief. No audio input, recording, switcher writes or image files.
#import <AVFoundation/AVFoundation.h>
#import <ImageIO/ImageIO.h>
#include <memory>
#include <BMDSwitcherAPI.h>
#include <array>
#include <atomic>
#include <cmath>
#include <algorithm>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <vector>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#include "picture.hpp"
static CFStringRef switcherIP;

namespace {
using RGB=std::array<unsigned char,640*360*3>;
struct Sample { Picture gray{}; std::shared_ptr<RGB> rgb; double time=0,wall=0,detail=0,light=0; int width=0,height=0; };
Sample live;
std::mutex lock;
double clockNow(){return NSProcessInfo.processInfo.systemUptime;}

template<class T> struct Ref {
    T* p=nullptr;
    ~Ref(){if(p)p->Release();}
    void** out(){return reinterpret_cast<void**>(&p);}
};

struct Route {
    Ref<IBMDSwitcherDiscovery> discovery;
    Ref<IBMDSwitcher> sw;
    Ref<IBMDSwitcherInputAux> aux;
    bool valid(){
        BMDSwitcherInputId source=-1;
        return aux.p && aux.p->GetInputSource(&source)==S_OK && source==6;
    }
    bool connect(){
        discovery.p=CreateBMDSwitcherDiscoveryInstance();
        BMDSwitcherConnectToFailure why{};
        if(!discovery.p || discovery.p->ConnectTo(switcherIP,&sw.p,&why)!=S_OK)return false;
        CFStringRef name=nullptr;
        if(sw.p->GetProductName(&name)!=S_OK||!name)return false;
        bool ok=CFEqual(name,CFSTR("ATEM Mini Extreme ISO G2"));
        CFRelease(name);
        if(!ok)return false;
        Ref<IBMDSwitcherInputIterator> it;
        if(sw.p->CreateIterator(IID_IBMDSwitcherInputIterator,it.out())!=S_OK)return false;
        for(;;){
            Ref<IBMDSwitcherInput> item;
            if(it.p->Next(&item.p)!=S_OK||!item.p)return false;
            BMDSwitcherInputId id=-1;
            if(item.p->GetInputId(&id)!=S_OK||id!=8300)continue;
            CFStringRef label=nullptr;
            if(item.p->GetLongName(&label)!=S_OK||!label)return false;
            bool thunder=CFEqual(label,CFSTR("Thunderbolt Out"));
            CFRelease(label);
            return thunder && item.p->QueryInterface(IID_IBMDSwitcherInputAux,aux.out())==S_OK && valid();
        }
    }
};
bool jpeg(int fd,const Sample& s){
    if(!s.rgb)return false;
    auto color=CGColorSpaceCreateDeviceRGB();
    auto provider=CGDataProviderCreateWithData(nullptr,s.rgb->data(),s.rgb->size(),nullptr);
    auto img=CGImageCreate(640,360,8,24,640*3,color,kCGImageAlphaNone,provider,nullptr,false,kCGRenderingIntentDefault);
    CGDataProviderRelease(provider);
    CGColorSpaceRelease(color);
    if(!img)return false;
    NSMutableData* data=[NSMutableData data];
    auto dest=CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data, CFSTR("public.jpeg"),1,nullptr);
    if(!dest){CGImageRelease(img);return false;}
    NSDictionary* opts=@{(__bridge NSString*)kCGImageDestinationLossyCompressionQuality:@0.78};
    CGImageDestinationAddImage(dest,img,(__bridge CFDictionaryRef)opts);
    bool ok=CGImageDestinationFinalize(dest);
    CFRelease(dest);
    CGImageRelease(img);
    if(!ok || data.length==0 || data.length>1048576)return false;
    if(dprintf(fd,"JPEG %.6f %zu\n",s.wall,(size_t)data.length)<0)return false;
    size_t sent=0;
    while(sent<data.length){
        auto n=write(fd,(const char*)data.bytes+sent,data.length-sent);
        if(n<=0)return false;
        sent+=n;
    }
    return true;
}

}
@interface PTZSamples : NSObject<AVCaptureVideoDataOutputSampleBufferDelegate>
@end
@implementation PTZSamples
-(void)captureOutput:(AVCaptureOutput*)out didOutputSampleBuffer:(CMSampleBufferRef)buffer fromConnection:(AVCaptureConnection*)con {
    @autoreleasepool {
        auto p=CMSampleBufferGetImageBuffer(buffer);
        if(!p || CVPixelBufferGetPixelFormatType(p)!=kCVPixelFormatType_32BGRA)return;
        if(CVPixelBufferLockBaseAddress(p,kCVPixelBufferLock_ReadOnly)!=kCVReturnSuccess)return;
        auto data=static_cast<const unsigned char*>(CVPixelBufferGetBaseAddress(p));
        Sample sample;
        sample.width=(int)CVPixelBufferGetWidth(p);
        sample.height=(int)CVPixelBufferGetHeight(p);
        size_t stride=CVPixelBufferGetBytesPerRow(p);
        if(data && sample.width>=W && sample.height>=H){
            for(int y=0;y<H;++y){
                const auto row=data+((y*sample.height+sample.height/2)/H)*stride;
                for(int x=0;x<W;++x){
                    auto c=row+4*((x*sample.width+sample.width/2)/W);
                    sample.gray[y*W+x]=(29*c[0]+150*c[1]+77*c[2])>>8;
                }
            }
            sample.rgb=std::make_shared<RGB>();
            for(int y=0;y<360;++y){
                const auto row=data+((y*sample.height+sample.height/2)/360)*stride;
                auto dst=sample.rgb->data()+1920*y;
                for(int x=0;x<640;++x){
                    auto c=row+4*((x*sample.width+sample.width/2)/640);
                    *dst++=c[2]; *dst++=c[1]; *dst++=c[0];
                }
            }
            // Two-pixel luma differences in the central half of the image.
            // Only a scalar sharpness proxy and mean luminance leave the app.
            const auto luma=[](const unsigned char *p){
                return (29*p[0]+150*p[1]+77*p[2])>>8;
            };
            double energy=0,sum=0,n=0;
            for(int y=sample.height/4;y<3*sample.height/4;y+=3){
                const auto row=data+y*stride;
                for(int x=sample.width/4;x<3*sample.width/4;x+=3){
                    const auto c=row+4*x;
                    const int dx=luma(c+4)-luma(c-4);
                    const int dy=luma(c+stride)-luma(c-stride);
                    energy+=dx*dx+dy*dy;
                    sum+=luma(c);
                    n++;
                }
            }
            sample.detail=sqrt(energy/n);
            sample.light=sum/n;
            sample.time=clockNow();
            sample.wall=NSDate.date.timeIntervalSince1970;
            std::lock_guard<std::mutex> guard(lock);live=sample;
        }
        CVPixelBufferUnlockBaseAddress(p,kCVPixelBufferLock_ReadOnly);
    }
}
@end

static int run(int fd) {
    Route route;
    if(!route.connect()){dprintf(fd,"ERROR Thunderbolt Out must be Camera 6\n");return 1;}
    auto auth=[AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo];
    if(auth==AVAuthorizationStatusNotDetermined){
        dprintf(fd,"PERMISSION Allow PTZ Thief Frame Check to use video\n");
        dispatch_semaphore_t sem=dispatch_semaphore_create(0);
        [AVCaptureDevice requestAccessForMediaType:AVMediaTypeVideo completionHandler:^(BOOL){dispatch_semaphore_signal(sem);}];
        dispatch_semaphore_wait(sem,dispatch_time(DISPATCH_TIME_NOW,90LL*NSEC_PER_SEC));
    }
    if([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo]!=AVAuthorizationStatusAuthorized){
        dprintf(fd,"ERROR Camera access unavailable\n");return 1;
    }
    AVCaptureDevice* device=nil;
    for(AVCaptureDevice* d in [AVCaptureDeviceDiscoverySession discoverySessionWithDeviceTypes:@[AVCaptureDeviceTypeExternal] mediaType:AVMediaTypeVideo position:AVCaptureDevicePositionUnspecified].devices){
        if([d.localizedName isEqualToString:@"Blackmagic ATEM Mini Extreme ISO G2"] &&
           [d.modelID isEqualToString:@"DeckLink"] && d.transportType=='virt'){
            if(device){dprintf(fd,"ERROR Multiple DeckLink devices\n");return 1;}
            device=d;
        }
    }
    if(!device || !device.connected || device.inUseByAnotherApplication || !route.valid()){
        dprintf(fd,"ERROR Verified Thunderbolt device not available\n");return 1;
    }
    AVCaptureSession* session=[AVCaptureSession new];
    NSError* error=nil;
    AVCaptureDeviceInput* inDev=[AVCaptureDeviceInput deviceInputWithDevice:device error:&error];
    if(!inDev||![session canAddInput:inDev]){dprintf(fd,"ERROR DeckLink unavailable\n");return 1;}
    [session addInput:inDev];
    AVCaptureVideoDataOutput* output=[AVCaptureVideoDataOutput new];
    output.alwaysDiscardsLateVideoFrames=YES;
    output.videoSettings=@{(id)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA)};
    PTZSamples* sink=[PTZSamples new];
    [output setSampleBufferDelegate:sink queue:dispatch_queue_create("org.big.ptzthief.frames",DISPATCH_QUEUE_SERIAL)];
    if(![session canAddOutput:output]){dprintf(fd,"ERROR Video format unavailable\n");return 1;}
    [session addOutput:output];
    [session startRunning];
    Sample refs[3]{};
    // Volatile shot book. Saving and matching are distinct operations.
    std::vector<Sample> shots(101);
    char operation=0;
    // The authenticated local socket, capture state and verified Camera 6 route own this lifetime.
    dprintf(fd,"READY\n");
    while(session.running && device.connected && route.valid()){
        @autoreleasepool {
            char request;
            ssize_t n=recv(fd,&request,1,MSG_DONTWAIT);
            if(n==0 || (n==1 && !operation && request=='Q'))break;
            if(n<0 && errno!=EAGAIN && errno!=EWOULDBLOCK)break;
            if(n==1){
                if(!operation && (request=='S'||request=='M'||request=='B')){
                    operation=request;
                    continue;
                }
                Sample s;
                {std::lock_guard<std::mutex> guard(lock);s=live;}
                if(clockNow()-s.time>.35 || !s.time)dprintf(fd,"STALE\n");
                else if(operation){
                    int slot=(unsigned char)request;
                    if(slot<1 || slot>100)dprintf(fd,"INVALID\n");
                    else if(operation=='B'){
                        if(!jpeg(fd,shots[slot]))break;
                        shots[slot].rgb.reset();
                    }
                    else if(operation=='S'){
                        shots[slot]=s;
                        dprintf(fd,"SAVED %.6f %.3f\n",s.wall,contrast(s.gray));
                    }else{
                        auto& ref=shots[slot];
                        if(!ref.time || ref.width!=s.width || ref.height!=s.height)
                            dprintf(fd,"MISSING_OR_CHANGED\n");
                        else compare(fd,ref.gray,s.gray,s.wall);
                    }
                }
                else if(request=='J'){if(!jpeg(fd,s))break;}
                else if(request=='?')dprintf(fd,"VIDEO %d %d %.2f %.4f\n",s.width,s.height,contrast(s.gray),s.time);
                else if(request=='F')dprintf(fd,"DETAIL %.6f %.5f %.4f\n",s.wall,s.detail,s.light);
                else if(request=='1'||request=='2'){
                    auto& ref=refs[request-'0'];
                    if(!ref.time){ref=s;dprintf(fd,"REFERENCE %c %.2f\n",request,contrast(s.gray));}
                    else if(ref.width!=s.width||ref.height!=s.height)dprintf(fd,"FORMAT_CHANGED\n");
                    else compare(fd,ref.gray,s.gray);
                } else dprintf(fd,"INVALID\n");
                operation=0;
            }
            usleep(15000);
        }
    }
    [session stopRunning];[output setSampleBufferDelegate:nil queue:nullptr];
    (void)sink;
    return 0;
}
int main(int argc,char** argv){
    @autoreleasepool {
        if(argc!=3)return 2;
        switcherIP = CFStringCreateWithCString(nullptr,argv[2],kCFStringEncodingASCII);
        if(!switcherIP)return 2;
        struct sockaddr_un addr{};
        addr.sun_family=AF_UNIX;
        if(strlcpy(addr.sun_path,argv[1],sizeof(addr.sun_path))>=sizeof(addr.sun_path))return 2;
        int fd=socket(AF_UNIX,SOCK_STREAM,0);
        if(fd<0||connect(fd,(struct sockaddr*)&addr,sizeof(addr)))return 3;
        signal(SIGPIPE,SIG_IGN);
        int rc=run(fd);
        close(fd);
        return rc;
    }
}
