# Media dependency notices

2026-11-08. These dependencies run only in the Cloud function, not in the mini-program bundle. They validate bounded real image bytes before an image may enter review. No native image-processing binary or new service is required.

| Dependency | Pinned version | License and notice retained in deployment package |
| --- | --- | --- |
| jpeg-js | 0.4.4 | BSD-3-Clause, Copyright (c) 2014 Eugene Ware; `node_modules/jpeg-js/LICENSE`. Its decoder additionally retains Copyright 2011 notmasteryet and Apache-2.0 notice in `lib/decoder.js`. |
| pngjs | 7.0.0 | MIT, Luke Page and original contributors / Kuba Niegowski; `node_modules/pngjs/LICENSE`. |
| cos-nodejs-sdk-v5 | 3.0.0 | ISC, Tencent COS contributors; package license retained. Official COS SDK signs version-specific storage requests; added to avoid custom signing/XML code. |

Upstream: <https://github.com/jpeg-js/jpeg-js>, <https://github.com/pngjs/pngjs>. This project calls their decoders; it does not copy their source into product modules. The existing package preparation process copies complete dependency directories, including their licenses and source notices. The package verifier now checks these exact versions and that dependencies resolve inside the package. Keep all notices when producing any smaller future bundle.

COS upstream: <https://github.com/tencentyun/cos-nodejs-sdk-v5>. Only its public SDK is called; no upstream code is copied. Versioning must be separately approved and verified: enabling bucket versioning changes retention and cost, and an ordinary DELETE creates a marker rather than physically deleting a version. The new adapter always passes VersionId and verifies absence. A streaming PUT prevents ambiguous automatic SDK PUT retries; a real installed-SDK transport probe covers that behavior. Native read/delete metadata counters are conservative request upper bounds (including SDK retries), not measured billing; inventory scans and platform bills must also be budgeted.

The JPEG compression scans and PNG IDAT remain unchanged during privacy metadata removal. This is original-quality output, not a byte-identical copy of the selected file: embedded personal metadata and unsupported profiles are handled as documented in INTEGRATION.md. The dependency audit is evidence about known advisories at one point in time, not proof that decoding untrusted images has no risk. Resource bounds and fail-closed review remain mandatory.
