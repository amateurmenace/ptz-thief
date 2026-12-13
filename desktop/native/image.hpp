// Include in the HDMI-6-only helper after verifying the model and input.
#include <iomanip>
struct PictureField {
    const char *name;
    uint32_t group, parameter, kind, size;
    struct { double low, high; } bounds[4];
};
static constexpr PictureField fields[] = {
#include "image.inc"
};
class ImageSettings {
    IBMDSwitcherCameraControl *cc;
    static constexpr int target = 6;
    using Field = const PictureField&;

    bool get(Field f, double *values) {
        BMDSwitcherCameraControlParameterType kind{};
        uint32_t n = 0;
        if (cc->GetParameterInfo(target,f.group,f.parameter,&kind,&n)!=S_OK ||
            kind!=f.kind || n!=f.size) return false;
        if (!n) return kind==bmdSwitcherCameraControlParameterTypeVoidBool;
        int8_t bytes[4]{}; int16_t shorts[4]{}; int32_t ints[4]{};
        HRESULT hr = E_FAIL;
        switch (kind) {
            case bmdSwitcherCameraControlParameterTypeSigned8Bit:
                hr=cc->GetInt8s(target,f.group,f.parameter,&n,bytes); break;
            case bmdSwitcherCameraControlParameterTypeSigned16Bit:
                hr=cc->GetInt16s(target,f.group,f.parameter,&n,shorts); break;
            case bmdSwitcherCameraControlParameterTypeSigned32Bit:
                hr=cc->GetInt32s(target,f.group,f.parameter,&n,ints); break;
            case bmdSwitcherCameraControlParameterTypeFixedPoint16Bit:
                hr=cc->GetFloats(target,f.group,f.parameter,&n,values); break;
            default: return false;
        }
        if (hr!=S_OK || n!=f.size) return false;
        for (unsigned i=0;i<n;++i) {
            if (kind==bmdSwitcherCameraControlParameterTypeSigned8Bit) values[i]=bytes[i];
            if (kind==bmdSwitcherCameraControlParameterTypeSigned16Bit) values[i]=shorts[i];
            if (kind==bmdSwitcherCameraControlParameterTypeSigned32Bit) values[i]=ints[i];
            if (!std::isfinite(values[i]) || values[i]<f.bounds[i].low || values[i]>f.bounds[i].high) return false;
        }
        return true;
    }
public:
    explicit ImageSettings(IBMDSwitcherCameraControl *control):cc(control){}
    void read() {
        std::ostringstream out;
        out<<std::setprecision(17)<<"IMAGE {";
        bool first=true;
        for (auto& f: fields) {
            double values[4]{};
            if (!get(f,values)) continue;
            out<<(first?"":",")<<'"'<<f.name<<"\":[";
            for (unsigned i=0;i<f.size;++i) out<<(i?",":"")<<values[i];
            out<<"]";
            first=false;
        }
        std::cout<<out.str()<<"}"<<std::endl;
    }
    bool adjust(const std::string& params) {
        std::istringstream args(params);
        std::string name, extra;
        unsigned index;
        double before,v;
        if (!(args>>name>>index>>before>>v) || args>>extra ||
            !std::isfinite(v) || !std::isfinite(before)) return false;
        for (auto& f: fields) {
            if (name!=f.name) continue;
            double current[4]{};
            if (!get(f,current)) return false;
            if (!f.size) return name=="autoIris" && index==0 && before==0 && v==1 &&
                cc->SetFlags(target,0,5,0,nullptr)==S_OK;
            if (index>=f.size || current[index]!=before ||
                v<f.bounds[index].low || v>f.bounds[index].high ||
                (name=="wb" && index==0 && (v<3200 || v>5600))) return false;
            current[index]=v;
            if (f.kind==bmdSwitcherCameraControlParameterTypeFixedPoint16Bit)
                return cc->SetFloats(target,f.group,f.parameter,f.size,current)==S_OK;
            if (v!=std::trunc(v)) return false;
            if (f.kind==bmdSwitcherCameraControlParameterTypeSigned8Bit){
                int8_t b=static_cast<int8_t>(v);
                return cc->SetInt8s(target,f.group,f.parameter,1,&b)==S_OK;
            }
            if (f.kind==bmdSwitcherCameraControlParameterTypeSigned32Bit){
                int32_t i=static_cast<int32_t>(v);
                return cc->SetInt32s(target,f.group,f.parameter,1,&i)==S_OK;
            }
            if (name=="wb"){
                int16_t pair[]={static_cast<int16_t>(current[0]),static_cast<int16_t>(current[1])};
                return cc->SetInt16s(target,1,2,2,pair)==S_OK;
            }
        }
        return false;
    }
};
