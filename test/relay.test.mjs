import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalRelay} from '../relay.mjs';
import {displayClient} from '../live.mjs';

test('embedded local relay: mic press, mic-state and browser intent', async t => {
  const relay = createLocalRelay({port: 0});
  const {port} = await relay.listen();
  t.after(() => relay.close());
  const base = 'http://127.0.0.1:' + port;
  // faceboard side
  const controller = new AbortController();
  t.after(() => controller.abort());
  const stream = await fetch(base + '/faceboard/stream', {signal: controller.signal});
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames = [];
  const read = (async () => {
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});
        let split;
        while ((split = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, split); buffer = buffer.slice(split + 2);
          const data = frame.split('\n').find(l => l.startsWith('data: '))?.slice(6);
          if (data) frames.push(JSON.parse(data));
        }
      }
    } catch { /* aborted */ }
  })();
  t.after(() => read);
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual([frames[0].type, frames[0].kind, frames[0].micEnabled], ['relay', 'local', true]);

  // mic press arrives from faceboard
  const pressPromise = relay.waitMic();
  await fetch(base + '/faceboard/messages', {method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({type: 'mic', action: 'start'})});
  assert.deepEqual(await pressPromise, {id: 'microphone', action: 'start'});

  // mic-state flows down to faceboard
  relay.micState('calling');
  await new Promise(r => setTimeout(r, 30));
  assert.equal(frames.at(-1).type, 'mic-state');
  assert.equal(frames.at(-1).state, 'calling');

  // browser intent matched by acceptance number
  const intentPromise = relay.browserIntent({action: 'snapshot'});
  await new Promise(r => setTimeout(r, 30));
  const intent = frames.find(f => f.type === 'intent');
  assert.equal(intent.actor, 'gemini');
  await fetch(base + '/faceboard/messages', {method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({type: 'result', seq: intent.seq, id: intent.id, ok: true, result: {}})});
  assert.equal((await intentPromise).ok, true);
});

test('displayClient reports mic state to the relay and keeps ordinary buttons', async () => {
  const states = [];
  const relay = {micState: s => states.push(s), waitMic: async () => ({id: 'microphone'}),
    browserIntent: async () => ({ok: true})};
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push([url, options.body ? JSON.parse(options.body) : null]);
    return {ok: true, json: async () => ({buttons: [
      {id: 'yes', label: 'はい', enabled: true},
      {id: 'microphone', label: 'マイク', enabled: true},
    ]})};
  };
  const client = displayClient({relay, fetchImpl});
  await client.mic('idle', true, true);
  await client.mic('calling');
  assert.deepEqual(states, ['waiting', 'calling']);
  const patches = calls.filter(([url, body]) => body?.buttons);
  assert.deepEqual(patches[0][1].buttons.map(b => b.id), ['yes', 'microphone', 'gemini-fresh-call']);
  assert.deepEqual(patches[1][1].buttons.map(b => b.id), ['yes', 'microphone']);
  assert.equal((await client.waitMic()).id, 'microphone');
  assert.equal((await client.browserIntent({action: 'tabs'})).ok, true);
});
