// Compiles against Blackmagic's redistributable SDK headers.
#include <BMDSwitcherAPI.h>
#include <atomic>
#include <string>
#include <Network/Network.h>
#include <dispatch/dispatch.h>

// Ask macOS for the UDP path to one configured peer. No application
// datagram, control session, or receive listener is created by this check.
static int checkPath(const char *ip, const char *port) {
    const std::string service(port);
    if (service != "9910" && service != "9005" && service != "52381") return 2;
    auto endpoint = nw_endpoint_create_host(ip, port);
    auto settings = nw_parameters_create_secure_udp(NW_PARAMETERS_DISABLE_PROTOCOL,
                                                     NW_PARAMETERS_DEFAULT_CONFIGURATION);
    auto connection = nw_connection_create(endpoint, settings);
    if (!connection) return 21;
    auto queue = dispatch_queue_create("studio.ptzthief.path", DISPATCH_QUEUE_SERIAL);
    auto done = dispatch_semaphore_create(0);
    __block int result = 21;
    __block bool finished = false;
    nw_connection_set_queue(connection, queue);
    nw_connection_set_state_changed_handler(connection, ^(nw_connection_state_t state, nw_error_t) {
        if (finished) return;
        if (state == nw_connection_state_ready) result = 0;
        else if (state == nw_connection_state_waiting || state == nw_connection_state_failed) {
            auto path = nw_connection_copy_current_path(connection);
            result = path && nw_path_get_unsatisfied_reason(path) == nw_path_unsatisfied_reason_local_network_denied
                         ? 20 : 21;
            if (path) nw_release(path);
            // Waiting is recoverable, including while macOS refreshes the
            // responsible application's identity or presents the consent sheet.
            if (state == nw_connection_state_waiting) return;
        } else return;
        finished = true;
        dispatch_semaphore_signal(done);
    });
    nw_connection_start(connection);
    auto timeout = dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC));
    // Freeze the last observed reason on the state queue. In particular, a
    // late callback must not race the caller reading the timeout result.
    if (timeout) dispatch_sync(queue, ^{ finished = true; });
    nw_connection_cancel(connection);
    return result;
}
#include <cmath>
#include <cstdio>
#include <iostream>
#include <sstream>
#include <arpa/inet.h>
#include "image.hpp"

template<class T> struct SdkRef {
    T *p = nullptr;
    ~SdkRef() { if (p) p->Release(); }
    T *operator->() { return p; }
    void **out() { return reinterpret_cast<void **>(&p); }
};

static std::string take(CFStringRef str) {
    if (!str) return "";
    char buffer[1024] = {};
    CFStringGetCString(str, buffer, sizeof(buffer), kCFStringEncodingUTF8);
    CFRelease(str);
    std::string s(buffer);
    for (char &c : s) if ((unsigned char)c < 32) c = ' ';
    return s;
}

class Lost final : public IBMDSwitcherCallback {
    std::atomic<ULONG> refs{1};
public:
    HRESULT QueryInterface(REFIID, LPVOID *out) override { *out = nullptr; return E_NOINTERFACE; }
    ULONG AddRef() override { return ++refs; }
    ULONG Release() override {
        auto n = --refs;
        if (n == 0) delete this;
        return n;
    }
    HRESULT Notify(BMDSwitcherEventType type, BMDSwitcherVideoMode) override {
        if (type == bmdSwitcherEventTypeDisconnected) std::_Exit(12);
        return S_OK;
    }
};

int main(int argc, char **argv) {
    in_addr addr{};
    if (argc < 3 || inet_pton(AF_INET, argv[1], &addr) != 1) return 2;
    if (argc != 4) return 2;
    const std::string mode(argv[2]);
    if (mode == "check-path") return checkPath(argv[1], argv[3]);
    if ((mode != "sony-focus" && mode != "inspect") || std::string(argv[3]) != "6") return 2;
    constexpr int target = 6;
    SdkRef<IBMDSwitcherDiscovery> discover{CreateBMDSwitcherDiscoveryInstance()};
    if (!discover.p) { std::cerr << "ATEM SDK bundle unavailable\n"; return 3; }
    SdkRef<IBMDSwitcher> sw;
    BMDSwitcherConnectToFailure why{};
    auto ip = CFStringCreateWithCString(nullptr, argv[1], kCFStringEncodingASCII);
    auto result = discover->ConnectTo(ip, &sw.p, &why);
    CFRelease(ip);
    if (result != S_OK) { std::cerr << "ATEM connection failed " << why << "\n"; return 4; }
    CFStringRef product = nullptr;
    if (sw->GetProductName(&product) != S_OK) return 5;
    std::string model = take(product);
    if (model.find("Mini Extreme ISO G2") == std::string::npos) return 6;
    SdkRef<IBMDSwitcherCameraControl> cc;
    if (sw->QueryInterface(IID_IBMDSwitcherCameraControl, cc.out()) != S_OK) return 7;
    SdkRef<IBMDSwitcherInputIterator> it;
    if (sw->CreateIterator(IID_IBMDSwitcherInputIterator, it.out()) != S_OK) return 8;
    bool allowed = false, onePush = false, whiteBalance = false;
    for (;;) {
        SdkRef<IBMDSwitcherInput> item;
        if (it->Next(&item.p) != S_OK || !item.p) break;
        BMDSwitcherPortType port{};
        BMDSwitcherInputId id{};
        if (item->GetPortType(&port) != S_OK || port != bmdSwitcherPortTypeExternal ||
            item->GetInputId(&id) != S_OK || id < 1 || id > 8) continue;
        BMDSwitcherExternalPortType ext{};
        bool hdmi = item->GetCurrentExternalPortType(&ext) == S_OK && ext == bmdSwitcherExternalPortTypeHDMI;
        BMDSwitcherCameraControlParameterType kind{};
        uint32_t count = 0;
        bool focus = cc->GetParameterInfo(id, 0, 0, &kind, &count) == S_OK &&
            kind == bmdSwitcherCameraControlParameterTypeFixedPoint16Bit && count == 1;
        BMDSwitcherCameraControlParameterType afType{};
        uint32_t afCount = 0;
        bool af = hdmi && focus && cc->GetParameterInfo(id, 0, 1, &afType, &afCount) == S_OK
            && afType == bmdSwitcherCameraControlParameterTypeVoidBool && afCount == 0;
        if (id == target && hdmi && focus) {
            allowed = true;
            onePush = af;
            // Pocket Cinema Camera protocol, Video 1.3. Void trigger only.
            BMDSwitcherCameraControlParameterType wbType{};
            uint32_t wbCount = 0;
            whiteBalance = cc->GetParameterInfo(target, 1, 3, &wbType, &wbCount) == S_OK
                && wbType == bmdSwitcherCameraControlParameterTypeVoidBool && wbCount == 0;
        }
    }
    if (!allowed) { std::cerr << "HDMI destination or SDK focus unavailable\n"; return 9; }
    SdkRef<Lost> lost{new Lost};
    if (sw->AddCallback(lost.p) != S_OK) return 10;
    BMDSwitcherCameraControlParameterType pairType{};
    uint32_t pairCount = 0;
    auto readPair = [&](int16_t* values) {
        uint32_t count = 2;
        return cc->GetInt16s(target, 1, 2, &count, values) == S_OK && count == 2
            && values[0] >= 2500 && values[0] <= 10000 && std::abs(values[1]) <= 50;
    };
    int16_t current[2]{};
    bool card = cc->GetParameterInfo(target, 1, 2, &pairType, &pairCount) == S_OK
        && pairType == bmdSwitcherCameraControlParameterTypeSigned16Bit && pairCount == 2 && readPair(current);
    std::cout << "READY " << target << (onePush ? " AF" : "") << (whiteBalance ? " AWB" : "") << (card ? " CARD" : "") << std::endl;
    if (mode == "inspect") { sw->RemoveCallback(lost.p); return 0; }
    ImageSettings image(cc.p);
    std::string line;
    while (std::getline(std::cin, line)) {
        if (line == "IMAGE") {
            image.read();
            continue;
        }
        if (line.rfind("ADJUST ",0)==0) {
            std::cout << (image.adjust(line.substr(7)) ? "ACCEPTED" : "REFUSED") << std::endl;
            continue;
        }
        if (line == "ONE_PUSH" && onePush) {
            // Instantaneous autofocus has no payload. No mode or camera changes.
            if (cc->SetFlags(target, 0, 1, 0, nullptr) != S_OK) return 14;
            std::cout << "ACCEPTED" << std::endl;
            continue;
        }
        if (line == "AUTO_WB" && whiteBalance) {
            if (cc->SetFlags(target, 1, 3, 0, nullptr) != S_OK) return 15;
            std::cout << "ACCEPTED" << std::endl;
            continue;
        }
        if (card && line.rfind("KELVIN ",0)==0) {
            std::istringstream args(line.substr(7));
            int k=0;
            std::string extra;
            bool valid = (args >> k) && !(args >> extra) && k>=3200 && k<=5600 && readPair(current);
            if (valid) current[0] = static_cast<int16_t>(k);
            bool sent = valid && cc->SetInt16s(target, 1, 2, 2, current) == S_OK;
            std::cout << (sent ? "ACCEPTED" : "REFUSED") << std::endl;
            continue;
        }
        if (card && line == "READ_WB") {
            if (readPair(current))
                std::cout << "PAIR " << current[0] << " " << current[1] << std::endl;
            else std::cout << "REFUSED" << std::endl;
            continue;
        }
        if (card && line.rfind("CARD ",0)==0) {
            std::istringstream args(line.substr(5));
            int16_t previous[2]{}, next[2]{};
            std::string unused;
            bool allowed = (args >> previous[0] >> previous[1] >> next[0] >> next[1])
                && !(args >> unused) && next[0] >= 2500 && next[0] <= 10000 && std::abs(next[1]) <= 50
                && readPair(current) && previous[0] == current[0] && previous[1] == current[1]
                && std::abs(next[0]-current[0]) <= 600 && std::abs(next[1]-current[1]) <= 8;
            bool sent = allowed && cc->SetInt16s(target, 1, 2, 2, next) == S_OK;
            std::cout << (sent ? "ACCEPTED" : "REFUSED") << std::endl;
            continue;
        }
        std::istringstream input(line);
        double delta;
        std::string extra;
        if (!(input >> delta) || input >> extra || !std::isfinite(delta) ||
            delta == 0 || std::abs(delta) > 0.0625) return 11;
        // One relative step. Never assign an absolute focus from an estimate.
        if (cc->OffsetFloats(target, 0, 0, 1, &delta) != S_OK) return 13;
        std::cout << "ACCEPTED" << std::endl;
    }
    sw->RemoveCallback(lost.p);
    return 0;
}
