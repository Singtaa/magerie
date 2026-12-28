#include "websocket/WebSocketClient.h"
#import <Foundation/Foundation.h>
#include <atomic>

namespace magerie {

class AppleWebSocketClient : public IWebSocketClient {
    NSURLSession* _session = nil;
    NSURLSessionWebSocketTask* _task = nil;
    bool _connected = false;
    bool _intentionalClose = false;

    // Prevent callbacks after close — atomic for cross-thread safety
    std::shared_ptr<std::atomic<bool>> _alive = std::make_shared<std::atomic<bool>>(true);

public:
    ~AppleWebSocketClient() {
        _alive->store(false);
        if (_task) {
            [_task cancel];
            _task = nil;
        }
        if (_session) {
            [_session invalidateAndCancel];
            _session = nil;
        }
    }

    void Connect(const std::string& url) override {
        @autoreleasepool {
            if (_task) {
                [_task cancel];
                _task = nil;
            }
            if (_session) {
                [_session invalidateAndCancel];
            }

            _connected = false;
            _intentionalClose = false;
            _alive->store(true);

            NSString* urlStr = [NSString stringWithUTF8String:url.c_str()];
            NSURL* nsURL = [NSURL URLWithString:urlStr];
            if (!nsURL) {
                auto alive = _alive;
                auto errCb = onError;
                // Build the message now: `url` is a reference to the binding's
                // local, gone by the time the block runs (#747 sweep).
                std::string message = "Invalid URL: " + url;
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!alive->load()) return;
                    if (errCb) errCb(message);
                });
                return;
            }

            _session = [NSURLSession sessionWithConfiguration:[NSURLSessionConfiguration defaultSessionConfiguration]
                                                     delegate:nil
                                                delegateQueue:nil];
            _task = [_session webSocketTaskWithURL:nsURL];
            [_task resume];

            // Schedule open detection and start receive loop
            auto alive = _alive;
            auto openCb = onOpen;
            auto closeCb = onClose;
            auto errCb = onError;

            // Send a ping to detect connection success
            [_task sendPingWithPongReceiveHandler:^(NSError* error) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!alive->load()) return;
                    if (error) {
                        _connected = false;
                        if (errCb) errCb(std::string([error.localizedDescription UTF8String]));
                        if (closeCb) closeCb(1006, "Connection failed");
                        return;
                    }
                    _connected = true;
                    if (openCb) openCb();
                });
            }];

            // Start receive loop
            ReceiveLoop();
        }
    }

    void Send(const std::string& text) override {
        if (!_task || !_connected) return;
        @autoreleasepool {
            NSString* nsText = [NSString stringWithUTF8String:text.c_str()];
            NSURLSessionWebSocketMessage* msg =
                [[NSURLSessionWebSocketMessage alloc] initWithString:nsText];

            auto alive = _alive;
            auto errCb = onError;
            [_task sendMessage:msg completionHandler:^(NSError* error) {
                if (error && alive->load()) {
                    dispatch_async(dispatch_get_main_queue(), ^{
                        if (!alive->load()) return;
                        if (errCb) errCb(std::string([error.localizedDescription UTF8String]));
                    });
                }
            }];
        }
    }

    void Close(int code, const std::string& reason) override {
        _intentionalClose = true;
        _connected = false;
        _alive->store(false);
        if (_task) {
            @autoreleasepool {
                NSData* reasonData = nil;
                if (!reason.empty()) {
                    reasonData = [NSData dataWithBytes:reason.c_str() length:reason.size()];
                }
                [_task cancelWithCloseCode:(NSURLSessionWebSocketCloseCode)code reason:reasonData];
                _task = nil;
            }
        }
    }

    bool IsConnected() const override {
        return _connected;
    }

private:
    void ReceiveLoop() {
        if (!_task) return;

        auto alive = _alive;
        auto msgCb = onMessage;
        auto closeCb = onClose;
        auto errCb = onError;

        // Prevent accessing _task from the background completion handler — it may
        // be nil'd by Close() on the main thread.  Capture the bare pointer; NSURLSession
        // retains the task for the duration of the completion block, so it stays valid.
        auto* task = _task;

        [task receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage* message, NSError* error) {
            if (!alive->load()) return;

            if (error) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!alive->load()) return;
                    _connected = false;
                    if (!_intentionalClose) {
                        if (errCb) errCb(std::string([error.localizedDescription UTF8String]));
                        if (closeCb) closeCb(1006, "Connection lost");
                    }
                });
                return;
            }

            if (message.type == NSURLSessionWebSocketMessageTypeString) {
                std::string text = std::string([message.string UTF8String]);
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!alive->load()) return;
                    if (msgCb) msgCb(text);
                });
            }

            // Continue listening — dispatch to main thread to safely access _task
            dispatch_async(dispatch_get_main_queue(), ^{
                if (alive->load()) {
                    ReceiveLoop();
                }
            });
        }];
    }
};

std::unique_ptr<IWebSocketClient> CreateWebSocketClient() {
    return std::make_unique<AppleWebSocketClient>();
}

} // namespace magerie
