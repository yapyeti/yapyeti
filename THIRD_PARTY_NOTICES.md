# Third-party notices

Code of other projects that is inside this repository. The packages that `npm ci` downloads have their own licenses; most
bring the text in `node_modules/<package>`.

## Baileys and baileys-voip

`patches/baileys+7.3.1.patch` and `patches/baileys-voip+0.1.3.patch` contain parts of
[Baileys](https://github.com/WhiskeySockets/Baileys) and of `baileys-voip`, changed as `patches/README.md` tells. Both
have this license, and so does `baileys-core`, which Baileys downloads and whose package comes without the text (the ones
of its components are in its `THIRD_PARTY_LICENSES.md`):

```text
MIT License

Copyright (c) 2026 Rajeh Taher/WhiskeySockets

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## CodeChat

`src/utils/use-multi-file-auth-state-provider-files.ts` comes from
[CodeChat WhatsApp API](https://github.com/code-chat-br/whatsapp-api), by Cleber Wilson, under the Apache License 2.0. Its
notice is at the top of the file. See also [NOTICE](./NOTICE).

## Saira

`saira-latin.woff2`, in `tools/voip-browser-phone/page` and in `tools/web-panel/page`, is the Latin part of
[Saira](https://github.com/Omnibus-Type/Saira), by The Saira Project Authors, under the SIL Open Font License 1.1. Its text
goes with each one: in `tools/voip-browser-phone/page/OFL-Saira.txt`, and at the top of `tools/web-panel/page/saira.css`.
