// Embedded local relay: faceboard-gemini is a local server that uses
// the faceboard-relay protocol kernel internally. faceboard dials
// http://127.0.0.1:8788 and stays connected; this adapter is the
// controller (voice + microphone management only). The same envelope
// runs over https to the ze relay for Dot. Keep in sync with
// faceboard-relay (PROTOCOL.md); once faceboard-relay is on npm this
// module becomes a dependency instead of a copy.
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';

// faceboard-relay core: the relay protocol kernel.
//
// The protocol is HTTP. Dot talks https to nginx on ze, nginx talks
// http to this relay; faceboard talks http to a local relay embedded
// in faceboard-muse / faceboard-gemini. The envelope is identical.
//
// The relay only forwards and numbers messages. It runs nothing and
// makes no safety decision: execution and safety live in faceboard,
// judgement lives in the controller (Dot / the voice adapter).
//
// - Intents get an acceptance number (seq) from POST /intents and are
//   streamed to faceboard over GET /faceboard/stream (SSE) with a
//   downSeq, so a reconnecting faceboard resumes with ?after=.
// - Everything faceboard sends up (hello / accepted / result / event /
//   mic / state) is numbered with a streamSeq and streamed to
//   controllers over GET /events (SSE), resumable with ?after=.
// - The connected relay manages the microphone: a local relay enables
//   it, the remote (ze) relay leaves it disabled.


const PROTOCOL = 1;

function createRelay({kind = 'local', historyLimit = 1000, capabilities = null, onSettings = null} = {}) {
  if (!['local', 'remote'].includes(kind)) throw new Error('Invalid relay kind');
  const bootId = randomUUID();
  let faceboardSend = null;
  let lastState = null;
  let seq = 0, streamSeq = 0, downSeq = 0;
  const streamHistory = [];
  const downHistory = [];
  const streamListeners = new Set();

  const micEnabled = kind === 'local';
  // Capabilities declare what this connection can stream. Real-time
  // voice captions need the voice session (local muse/gemini relay);
  // Dot over the ze relay can stream text captions/status/progress.
  // Duet (Slack, delayed) and Muse on iPhone (no inbound channel)
  // do not declare captions. Provider settings are local-only and
  // secrets are stored by the adapter, never echoed by the relay.
  const lastCaptionAt = {}, pendingCaption = {}, captionTimer = {};
  let declared = capabilities ?? (kind === 'remote'
    ? {voice: false, captions: true, display: true, settings: null}
    : {voice: true, captions: true, display: true, settings: null});
  const publicCapabilities = () => ({
    voice: kind === 'local' && declared.voice === true,
    captions: declared.captions === true,
    display: declared.display === true || declared.captions === true,
    mic: micEnabled,
    settings: kind === 'local' ? (declared.settings ?? null) : null,
  });
  const status = () => ({
    ok: true, protocol: PROTOCOL, bootId, kind, micEnabled,
    connected: !!faceboardSend, capabilities: publicCapabilities(),
    lastStreamSeq: streamSeq, lastDownSeq: downSeq,
    state: lastState,
  });

  function publish(message) {
    const entry = {...message, streamSeq: ++streamSeq, bootId};
    streamHistory.push(entry);
    if (streamHistory.length > historyLimit) streamHistory.shift();
    for (const listener of streamListeners) listener(entry);
    return entry;
  }
  function down(message) {
    const entry = {...message, downSeq: ++downSeq, bootId};
    downHistory.push(entry);
    if (downHistory.length > historyLimit) downHistory.shift();
    faceboardSend?.(entry);
    return entry;
  }

  return {
    status,
    // faceboard side -------------------------------------------------
    attachFaceboard(send, after = 0) {
      faceboardSend = send;
      send({type: 'relay', protocol: PROTOCOL, kind, micEnabled, bootId,
        capabilities: publicCapabilities()});
      for (const entry of downHistory) if (entry.downSeq > after) send(entry);
      publish({type: 'relay', event: 'attached', kind, micEnabled});
      return () => {
        if (faceboardSend !== send) return;
        faceboardSend = null;
        publish({type: 'relay', event: 'detached', kind, micEnabled});
      };
    },
    fromFaceboard(message) {
      if (message?.state) lastState = message.state;
      if (message?.type === 'settings') {
        // Namespaced provider settings: hand values to the local
        // adapter (which stores secrets) and publish keys only.
        onSettings?.(message.namespace, message.values ?? {});
        return publish({type: 'settings', namespace: message.namespace,
          keys: Object.keys(message.values ?? {})});
      }
      return publish(message);
    },
    setCapabilities(next) {
      declared = next;
      down({type: 'capabilities', capabilities: publicCapabilities()});
    },
    caption({text, final = false, speaker = 'assistant', phraseId = null} = {}) {
      if (!publicCapabilities().captions || typeof text !== 'string') return false;
      const who = ['user', 'assistant'].includes(speaker) ? speaker : 'assistant';
      // Partials are high-frequency: coalesce to the latest text at
      // most every 100ms per speaker so the stream never backs up.
      // Finals go out immediately.
      const now = Date.now();
      if (final !== true && now - (lastCaptionAt[who] ?? 0) < 100) {
        pendingCaption[who] = {text, phraseId};
        if (!captionTimer[who]) {
          captionTimer[who] = setTimeout(() => {
            captionTimer[who] = null;
            const pending = pendingCaption[who];
            pendingCaption[who] = null;
            if (pending) this.caption({text: pending.text, speaker: who,
              phraseId: pending.phraseId});
          }, 100 - (now - lastCaptionAt[who]));
          captionTimer[who].unref?.();
        }
        return true;
      }
      lastCaptionAt[who] = now;
      pendingCaption[who] = null;
      down({type: 'caption', text: text.slice(0, 500), final: final === true,
        speaker: who, phraseId});
      return true;
    },
    display(display) {
      if (!publicCapabilities().display || !display || typeof display !== 'object') return false;
      down({type: 'display', ...display});
      return true;
    },
    // controller side ------------------------------------------------
    submitIntent({id, actor, request} = {}) {
      if (!faceboardSend) return null;
      const intent = {
        type: 'intent', seq: ++seq,
        id: typeof id === 'string' && id ? id : 'i-' + seq,
        actor: typeof actor === 'string' && actor ? actor : 'custom',
        request,
      };
      down(intent);
      return {seq: intent.seq, id: intent.id};
    },
    micState(state) {
      if (!['waiting', 'connecting', 'calling'].includes(state)) return false;
      down({type: 'mic-state', state});
      return true;
    },
    subscribe(after, listener) {
      const oldest = streamHistory[0]?.streamSeq ?? streamSeq + 1;
      if (after > 0 && after < oldest - 1) {
        listener({type: 'resync', streamSeq, bootId, state: lastState,
          connected: !!faceboardSend, kind, micEnabled});
      } else {
        for (const entry of streamHistory) if (entry.streamSeq > after) listener(entry);
      }
      streamListeners.add(listener);
      return () => streamListeners.delete(listener);
    },
  };
}

export const DEFAULT_RELAY_PORT = 8788;
export const DEFAULT_RELAY_HOST = '127.0.0.1';

const MAX_BODY = 65536;

function json(res, status, value) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(value));
}
async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request too large'), {status: 413});
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON'), {status: 400}); }
}
function sse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no', 'Cache-Control': 'no-store', Connection: 'keep-alive',
  });
  return message => {
    if (!res.destroyed) res.write('data: ' + JSON.stringify(message) + '\n\n');
  };
}

export function createRelayServer({relay, kind = 'local', token = '', heartbeatMs = 15000} = {}) {
  const core = relay ?? createRelay({kind});
  const authorized = req => !token || req.headers.authorization === 'Bearer ' + token;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://relay.invalid');
      const route = url.pathname;
      if (req.method === 'GET' && route === '/health') return json(res, 200, core.status());
      if (!authorized(req)) return json(res, 401, {error: 'unauthorized'});

      if (req.method === 'GET' && route === '/faceboard/stream') {
        const after = Number(url.searchParams.get('after') ?? '0') || 0;
        const send = sse(res);
        const detach = core.attachFaceboard(send, after);
        const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': heartbeat\n\n'); }, heartbeatMs);
        heartbeat.unref();
        res.on('close', () => { clearInterval(heartbeat); detach(); });
        return;
      }
      if (req.method === 'POST' && route === '/faceboard/messages') {
        const message = await body(req);
        if (!message || typeof message !== 'object' || Array.isArray(message) ||
            !['hello', 'accepted', 'result', 'event', 'mic', 'state', 'settings'].includes(message.type)) {
          return json(res, 400, {error: 'invalid message'});
        }
        const entry = core.fromFaceboard(message);
        return json(res, 202, {streamSeq: entry.streamSeq});
      }
      if (req.method === 'POST' && route === '/intents') {
        const input = await body(req);
        if (!input || typeof input !== 'object' || Array.isArray(input) ||
            !input.request || typeof input.request !== 'object') {
          return json(res, 400, {error: 'invalid intent'});
        }
        const accepted = core.submitIntent(input);
        if (!accepted) return json(res, 503, {error: 'faceboard_offline'});
        return json(res, 202, accepted);
      }
      if (req.method === 'GET' && route === '/events') {
        const after = Number(url.searchParams.get('after') ?? '0') || 0;
        const send = sse(res);
        const unsubscribe = core.subscribe(after, send);
        const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': heartbeat\n\n'); }, heartbeatMs);
        heartbeat.unref();
        res.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
        return;
      }
      if (req.method === 'GET' && route === '/state') return json(res, 200, core.status());
      if (req.method === 'POST' && route === '/caption') {
        const input = await body(req);
        if (!core.caption(input ?? {})) return json(res, 400, {error: 'captions unavailable'});
        return json(res, 202, {ok: true});
      }
      if (req.method === 'POST' && route === '/display') {
        const input = await body(req);
        if (!core.display(input)) return json(res, 400, {error: 'display unavailable'});
        return json(res, 202, {ok: true});
      }
      if (req.method === 'POST' && route === '/mic-state') {
        const input = await body(req);
        if (!core.micState(input?.state)) return json(res, 400, {error: 'invalid mic state'});
        return json(res, 202, {ok: true});
      }
      return json(res, 404, {error: 'not found'});
    } catch (err) {
      return json(res, err.status ?? 400, {error: err.message});
    }
  });

  return {
    server,
    relay: core,
    async listen({port = DEFAULT_RELAY_PORT, host = DEFAULT_RELAY_HOST} = {}) {
      const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
      if (!loopback && !token) throw new Error('RELAY_TOKEN is required for a non-loopback bind');
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(); });
      });
      const address = server.address();
      return {port: address.port, host: address.address};
    },
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

// Adapter-facing wrapper: microphone presses and browser intents.
export function createLocalRelay({port=DEFAULT_RELAY_PORT,host=DEFAULT_RELAY_HOST,token='',capabilities=null,onSettings=null}={}){
  const app=createRelayServer({relay:createRelay({kind:'local',capabilities,onSettings}),token});
  const relay=app.relay;
  const micQueue=[];const micWaiters=[];
  const results=new Map();
  relay.subscribe(0,message=>{
    if(message.type==='mic'){
      const press={id:'microphone',action:message.action};
      if(micWaiters.length)micWaiters.shift()(press);else micQueue.push(press);
    }
    if(message.type==='result'&&results.has(message.seq)){
      results.get(message.seq)(message);results.delete(message.seq);
    }
  });
  return {
    relay,
    listen:()=>app.listen({port,host}),
    close:()=>app.close(),
    status:()=>relay.status(),
    micState:state=>relay.micState(state),
    caption:value=>relay.caption(value),
    display:value=>relay.display(value),
    setCapabilities:value=>relay.setCapabilities(value),
    waitMic(signal){
      if(micQueue.length)return Promise.resolve(micQueue.shift());
      return new Promise((resolve,reject)=>{
        const waiter=press=>{signal?.removeEventListener('abort',onAbort);resolve(press);};
        const onAbort=()=>{const i=micWaiters.indexOf(waiter);if(i>=0)micWaiters.splice(i,1);reject(signal.reason??new Error('aborted'));};
        if(signal?.aborted)return onAbort();
        micWaiters.push(waiter);
        signal?.addEventListener('abort',onAbort,{once:true});
      });
    },
    // Browser operation intent through the relay; resolves with the
    // result matched by acceptance number.
    browserIntent(request,{actor='gemini',timeoutMs=30000}={}){
      const accepted=relay.submitIntent({actor,request});
      if(!accepted)return Promise.reject(Object.assign(new Error('faceboard_offline'),{code:'faceboard_offline'}));
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{results.delete(accepted.seq);reject(new Error('relay result timeout'));},timeoutMs);
        timer.unref?.();
        results.set(accepted.seq,message=>{clearTimeout(timer);resolve(message);});
      });
    },
  };
}
