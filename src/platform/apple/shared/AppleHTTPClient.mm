#include "http/HTTPClient.h"
#import <Foundation/Foundation.h>

namespace magerie {

HTTPResponse PerformHTTPRequest(const HTTPRequest& request,
                                HTTPCancelRegistry* cancelRegistry) {
    HTTPResponse response;

    @autoreleasepool {
        NSString* urlString = [NSString stringWithUTF8String:request.url.c_str()];
        NSURL* url = [NSURL URLWithString:urlString];
        if (!url) {
            response.error = "Invalid URL: " + request.url;
            return response;
        }

        NSMutableURLRequest* req = [NSMutableURLRequest requestWithURL:url];
        req.HTTPMethod = [NSString stringWithUTF8String:request.method.c_str()];
        req.timeoutInterval = request.timeoutSeconds;

        for (const auto& [key, value] : request.headers) {
            [req setValue:[NSString stringWithUTF8String:value.c_str()]
                forHTTPHeaderField:[NSString stringWithUTF8String:key.c_str()]];
        }

        if (!request.body.empty()) {
            req.HTTPBody = [NSData dataWithBytes:request.body.c_str()
                                          length:request.body.size()];
        }

        // Use semaphore to make the async NSURLSession call synchronous
        // (safe because this runs on a TaskQueue worker thread, not main thread)
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        __block NSData* responseData = nil;
        __block NSHTTPURLResponse* httpResponse = nil;
        __block NSError* responseError = nil;

        NSURLSessionDataTask* task = [[NSURLSession sharedSession]
            dataTaskWithRequest:req
            completionHandler:^(NSData* data, NSURLResponse* resp, NSError* error) {
                responseData = data;
                httpResponse = (NSHTTPURLResponse*)resp;
                responseError = error;
                dispatch_semaphore_signal(sem);
            }];
        [task resume];

        // Register a cancel hook so App::Shutdown can abort this request instead
        // of blocking the quit on the (up to timeoutInterval) network wait.
        // [task cancel] makes the completion handler fire with
        // NSURLErrorCancelled, which signals `sem` and unblocks the wait below.
        // The strong capture of `task` keeps it alive while the hook is armed.
        uint64_t cancelToken = 0;
        if (cancelRegistry) {
            cancelToken = cancelRegistry->Register([task]() { [task cancel]; });
        }

        dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);

        if (cancelRegistry && cancelToken) {
            cancelRegistry->Unregister(cancelToken);
        }

        if (responseError) {
            response.error = std::string([responseError.localizedDescription UTF8String]);
            return response;
        }

        response.statusCode = (int)httpResponse.statusCode;
        response.ok = response.statusCode >= 200 && response.statusCode < 300;

        if (responseData) {
            if (request.binaryResponse) {
                const uint8_t* bytes = (const uint8_t*)responseData.bytes;
                response.data.assign(bytes, bytes + responseData.length);
            } else {
                NSString* str = [[NSString alloc] initWithData:responseData
                                                      encoding:NSUTF8StringEncoding];
                if (str) {
                    response.body = std::string([str UTF8String]);
                } else {
                    response.error = "Failed to decode response as UTF-8";
                }
            }
        }
    }

    return response;
}

} // namespace magerie

// Streaming / resumable download (#343)

namespace magerie {
// Per-download state shared with the NSURLSession delegate (which runs on its
// own background queue). Lives on the worker stack; the worker blocks on the
// semaphore until the delegate completes, so this outlives every callback.
struct DLContext {
    DownloadSink* sink = nullptr;
    const DownloadProgressFn* onProgress = nullptr;
    const DownloadIsCancelledFn* isCancelled = nullptr;
    int statusCode = 0;
    long long expectedTotal = 0;     // full size incl. resumed bytes, 0 = unknown
    bool userCancelled = false;
    bool rangeNotSatisfiable = false; // 416 -> partial already complete, treat ok
    std::string error;
};
} // namespace magerie

@interface MagerieDLDelegate : NSObject <NSURLSessionDataDelegate>
@property (nonatomic, assign) magerie::DLContext* ctx;
@property (nonatomic, strong) id sem; // dispatch_semaphore_t (ObjC under ARC)
@end

@implementation MagerieDLDelegate

- (void)URLSession:(NSURLSession*)session
          dataTask:(NSURLSessionDataTask*)dataTask
didReceiveResponse:(NSURLResponse*)response
 completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
    NSHTTPURLResponse* http = (NSHTTPURLResponse*)response;
    _ctx->statusCode = (int)http.statusCode;
    long long existing = _ctx->sink->ExistingBytes();

    if (_ctx->statusCode == 416) {
        // Range Not Satisfiable: the partial is already the whole file.
        _ctx->rangeNotSatisfiable = true;
        completionHandler(NSURLSessionResponseCancel);
        return;
    }
    if (existing > 0 && _ctx->statusCode == 200) {
        // Server ignored our Range and is resending from byte 0: restart.
        std::string err;
        if (!_ctx->sink->Restart(err)) {
            _ctx->error = err;
            completionHandler(NSURLSessionResponseCancel);
            return;
        }
        existing = 0;
    }
    long long remaining = http.expectedContentLength; // this body; -1 if unknown
    _ctx->expectedTotal = (remaining > 0) ? (existing + remaining) : 0;
    completionHandler(NSURLSessionResponseAllow);
}

- (void)URLSession:(NSURLSession*)session
          dataTask:(NSURLSessionDataTask*)dataTask
    didReceiveData:(NSData*)data {
    if (_ctx->isCancelled && *_ctx->isCancelled && (*_ctx->isCancelled)()) {
        _ctx->userCancelled = true;
        [dataTask cancel];
        return;
    }
    __block std::string err;
    __block bool ok = true;
    magerie::DLContext* ctx = _ctx;
    [data enumerateByteRangesUsingBlock:^(const void* bytes, NSRange range, BOOL* stop) {
        if (!ctx->sink->Write(bytes, range.length, err)) {
            ok = false;
            *stop = YES;
        }
    }];
    if (!ok) {
        _ctx->error = err;
        [dataTask cancel];
        return;
    }
    if (_ctx->onProgress && *_ctx->onProgress) {
        (*_ctx->onProgress)(_ctx->sink->Written(), _ctx->expectedTotal);
    }
}

- (void)URLSession:(NSURLSession*)session
              task:(NSURLSessionTask*)task
didCompleteWithError:(NSError*)error {
    if (error && error.code == NSURLErrorCancelled) {
        // Cancellation paths: 416 (success), user/shutdown cancel, or a write
        // error that already cancelled the task (error already set).
        if (!_ctx->rangeNotSatisfiable && _ctx->error.empty()) {
            _ctx->error = "cancelled";
        }
    } else if (error) {
        if (_ctx->error.empty()) {
            _ctx->error = std::string([error.localizedDescription UTF8String]);
        }
    }
    dispatch_semaphore_signal((dispatch_semaphore_t)_sem);
}

@end

namespace magerie {

DownloadResult PerformDownload(const DownloadRequest& request,
                               const DownloadProgressFn& onProgress,
                               const DownloadIsCancelledFn& isCancelled,
                               HTTPCancelRegistry* cancelRegistry) {
    DownloadResult result;

    @autoreleasepool {
        NSString* urlString = [NSString stringWithUTF8String:request.url.c_str()];
        NSURL* url = [NSURL URLWithString:urlString];
        if (!url) {
            result.error = "Invalid URL: " + request.url;
            return result;
        }

        DownloadSink sink;
        std::string openErr;
        if (!sink.Open(request.destPath, request.resume, openErr)) {
            result.error = openErr;
            return result;
        }

        NSMutableURLRequest* req = [NSMutableURLRequest requestWithURL:url];
        req.HTTPMethod = @"GET";
        req.timeoutInterval = request.timeoutSeconds;
        for (const auto& [key, value] : request.headers) {
            [req setValue:[NSString stringWithUTF8String:value.c_str()]
                forHTTPHeaderField:[NSString stringWithUTF8String:key.c_str()]];
        }
        if (sink.ExistingBytes() > 0) {
            NSString* range = [NSString stringWithFormat:@"bytes=%lld-",
                               (long long)sink.ExistingBytes()];
            [req setValue:range forHTTPHeaderField:@"Range"];
        }

        DLContext ctx;
        ctx.sink = &sink;
        ctx.onProgress = onProgress ? &onProgress : nullptr;
        ctx.isCancelled = isCancelled ? &isCancelled : nullptr;

        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        MagerieDLDelegate* delegate = [[MagerieDLDelegate alloc] init];
        delegate.ctx = &ctx;
        delegate.sem = sem;

        NSURLSessionConfiguration* cfg =
            [NSURLSessionConfiguration defaultSessionConfiguration];
        cfg.timeoutIntervalForRequest = request.timeoutSeconds;
        cfg.timeoutIntervalForResource = request.timeoutSeconds;
        NSURLSession* session = [NSURLSession sessionWithConfiguration:cfg
                                                             delegate:delegate
                                                        delegateQueue:nil];
        NSURLSessionDataTask* task = [session dataTaskWithRequest:req];
        [task resume];

        // Shutdown cancel hook: abort the parked download so App::Shutdown does
        // not hang on the network wait (mirrors PerformHTTPRequest).
        uint64_t cancelToken = 0;
        if (cancelRegistry) {
            cancelToken = cancelRegistry->Register([task]() { [task cancel]; });
        }

        dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);

        if (cancelRegistry && cancelToken) {
            cancelRegistry->Unregister(cancelToken);
        }
        [session finishTasksAndInvalidate];

        result.statusCode = ctx.statusCode;
        if (ctx.rangeNotSatisfiable) {
            result.ok = ctx.error.empty();
        } else {
            result.ok = ctx.error.empty() && ctx.statusCode >= 200 && ctx.statusCode < 300;
        }
        result.error = ctx.error;
        sink.Finish(result);
    }

    return result;
}

} // namespace magerie
