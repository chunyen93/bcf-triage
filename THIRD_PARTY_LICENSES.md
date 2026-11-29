# Third-party licences

bcf-triage itself is MIT-licensed (see `LICENSE`). It ships or uses the following
third-party work, each under its own licence.

## ExcelJS 4.4.0 — MIT

`vendor/exceljs.bare.min.js`, copied unchanged from the `exceljs` npm package.
Copyright (c) 2014-2019 Guyon Roche. https://github.com/exceljs/exceljs
Licence text: `vendor/LICENSE-exceljs`.

The ExcelJS browser build bundles code from other packages (built upstream by ExcelJS;
the list below is read from the bundle's own module map, and each licence from the
package's metadata). Each keeps its own licence:

- MIT: @fast-csv/format, @fast-csv/parse, base64-js, buffer, core-util-is, dayjs,
  fast-csv, immediate, isarray, lie, lodash.escaperegexp, lodash.groupby,
  lodash.isboolean, lodash.isequal, lodash.isfunction, lodash.isnil, lodash.isundefined,
  lodash.uniq, process-nextick-args, readable-stream, safe-buffer, setimmediate,
  string_decoder, util-deprecate, uuid, xmlchars
- MIT or GPL-3.0-or-later (used here under MIT): jszip
- MIT and Zlib: pako
- ISC: inherits, saxes
- BSD-3-Clause: ieee754
- browserify's stand-ins for Node's built-in modules, MIT: crypto-browserify, events,
  stream-browserify, util, timers-browserify, process, and the crypto stack under them —
  asn1.js, bn.js, brorand, browserify-aes, browserify-cipher, browserify-des,
  browserify-rsa, buffer-xor, cipher-base, create-ecdh, create-hash, create-hmac, des.js,
  diffie-hellman, elliptic, evp_bytestokey, hash-base, hash.js, hmac-drbg, md5.js,
  miller-rabin, minimalistic-crypto-utils, pbkdf2, public-encrypt, randombytes,
  randomfill, ripemd160, safer-buffer
- the rest of that crypto stack: browserify-sign, minimalistic-assert, parse-asn1 (ISC);
  sha.js (MIT and BSD-3-Clause)
- browserify's module loader and empty stubs, MIT: browser-pack, browser-resolve, browserify

## fflate 0.8.2 — MIT

`vendor/fflate.js`, copied unchanged from the `fflate` npm package (`esm/browser.js`).
Copyright (c) 2023 Arjun Barrett. https://github.com/101arrowz/fflate
Licence text: `vendor/LICENSE-fflate`.

## IBM Plex fonts — SIL Open Font License 1.1

IBM Plex Sans, IBM Plex Serif and IBM Plex Mono, for the page's type, in
`design-system/fonts/` (part of the Fold-y design system copy).
Copyright © 2017–2020 IBM Corp. with Reserved Font Name "Plex".
https://github.com/IBM/plex — licence text: `design-system/fonts/OFL.txt`
