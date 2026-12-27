// Simulated calling engine, for tests only: `node --import ./test/support/simulated-voip.mjs dist/main.js`.
// The API, its voice code and the audio player are the real ones. Only the calls on WhatsApp are replaced, so nothing
// is dialled. A control server (SIMULATED_VOIP_PORT, loopback) plays the part of the other side:
//   GET  /managers                    how many engines were created, one per connected instance, in order
//   GET  /calls                       every call, with its status and the audio it was given
//   POST /ring   { manager, id, from, name }  somebody calls the instance of that engine
//   POST /miss   { manager, id, from, timestamp, offline }  nobody answered it. With `offline` its offer arrives too, late;
//                                     without it, an engine that did not see it ring says nothing, as the real one
//   POST /alert  { id }               the phone of the other side starts to ring
//   POST /answer { id }               the other side picks up a call placed by the API
//   POST /reject { id }               the other side declines a call placed by the API
//   POST /speak  { id, ms, hz }       the other side speaks. With `hz`, a tone, at the pace of a voice
//   POST /heard  { id }               what it was given to hear since the last time, silences too: { pcm }, in base64
//   POST /hangup { id }               the other side hangs up
import { registerHooks } from 'node:module';

const engine = new URL('./simulated-voip-engine.mjs', import.meta.url).href;

registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === 'baileys-voip' && context.parentURL !== engine
      ? { url: engine, format: 'module', shortCircuit: true }
      : nextResolve(specifier, context),
});
