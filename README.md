# Faceboard Gemini

A small optional voice client for Faceboard. It is a separate npm package.
It uses the same local display API as Muse. It does not modify Muse.
It opens Google Gemini Live only when you press the microphone.
It uses the Linux PulseAudio-compatible audio interface (PipeWire works).
The microphone and speaker must work. Install `pulseaudio-utils` if needed.

## Setup

Start Faceboard 1.0.14 or later. Install this package in a separate user-level npm directory.

```sh
npm install --prefix ~/.local/share/faceboard-voice --ignore-scripts faceboard-gemini@0.1.4
faceboard-setup voice --apply
```

Use this npm release after it is published.
Use the Faceboard Setup voice installer to add the user service.
Then open Faceboard settings. Select Gemini Live, paste your own API key
and save. Switch back to Muse in settings. No key is sent to the browser
after saving. The saved file is private to your Linux user.

The default model is `gemini-live-1`. Google has a free tier, subject to
its limits. Your Google project and billing settings apply.
The app writes token counts from Google's usage reports to the service log. It does not log speech, keys or message contents. The token counts are Google's report fields, not a flat per-minute price.
The default Bidi voice call ends after 45 seconds without speech or model
output, after 60 minutes in total (including reconnections), or on the
close button. It does not open a microphone or a Google connection while idle.
A single upstream WebSocket has a separate provider lifetime. Faceboard
enables Google's context-window compression and session resumption and
refreshes the socket after 55 minutes or when Google sends GoAway earlier.
Prefer a current resumable checkpoint at a completed turn. If the provider
does not supply one before a connection refresh, restore only the most recent
six completed turns (at most 6000 characters of text, with recognizable
credentials redacted). The bounded record stays in memory for the active
logical call and is discarded at its end. No audio, tool requests/results or
unfinished speech are replayed. Gemini Live 1 Bidi accepts user-role text
history, not historyConfig/model turns. Quoted context is sent as a user-role
clientContent message with turnComplete=false before the microphone starts,
so loading it does not trigger generation. Normal tools including Search are
declared at setup; no mid-session tool update is required. Unsolicited speech,
display and local tools are suppressed until new voice input, and new provider
speech evidence is required before any local tool is authorized.
If the deadline falls mid-utterance, the last completed conversation is
restored and the unfinished utterance is omitted. If no safe context exists,
or recovery fails, the call ends instead of restarting without context.
Unexpected transport loss may recover a completed record; setup, protocol,
authorization and quota errors are not retried automatically. Automatic
reconnects are capped at 12 per logical call. No resume handle, audio or
transcript is written to disk or service logs. Provider compression and
bounded text fallback cannot retain every fact from an hour of conversation.
The optional experimental Interactions transport is not covered by this
Bidi resumption logic.
The first version uses turn-based audio: while Gemini speaks, local
microphone audio is not forwarded to avoid speaker feedback.

The six Faceboard UI tools work with facts Gemini knows, that you give it,
or that it obtains with Google Search. This adapter has no access to your private Muse data,
calendar, account, or terminal. It cannot run shell commands.
Actual access to other personal services will need separate work.

## Verify continuity without waiting an hour

The ordinary Bidi call cap remains 60 minutes. For a controlled test only,
set the environment variable `FACEBOARD_GEMINI_RECONNECT_TEST=30s` for the
Gemini adapter, then start it when Faceboard is not in a call. On a systemd
user service, an authorized operator may temporarily use:

```sh
systemctl --user set-environment FACEBOARD_GEMINI_RECONNECT_TEST=30s
systemctl --user restart faceboard-gemini.service
```

The 30-second deadline requests a connection handoff, waiting for a safe
completed turn and checkpoint (up to 15 seconds), or restores the latest
completed record when the provider has no handle. It does not shorten the
logical 60-minute call. The test mode accepts only `30s`; use the default
Bidi transport. Press the microphone once and say a fictional or harmless
test fact, e.g. 「のし鶏を作っています。次は弱火で7分です。覚えてね」.
After the model responds, wait for 再接続中… and then 通話中 (do not press the
microphone again). Ask 「何を作っていて、次の手順は？」 without repeating
the answer. Verify the actual response recalls both the dish and the 7-minute
step; a setup success alone does not demonstrate semantic recall.

Use only diagnostic event names in logs:

```sh
journalctl --user -u faceboard-gemini.service --since '5 minutes ago' --no-pager -o cat \
  | grep -E '^gemini-display session-(test-30s|connection-limit|goaway|resume-checkpoint|reconnecting|resumed|resume-unavailable|history-[a-z-]+|handle-[a-z-]+|handoff-pause|end-[a-z-]+)$'
```

A native handoff logs connection-limit, resume-checkpoint, reconnecting and
resumed. A text fallback instead logs session-history-fallback,
session-history-seed-start and session-history-context-sent. The events
session-handle-received, session-handle-busy and session-handle-unavailable
report provider checkpoint eligibility without exposing its value.
If session-resume-unavailable appears, recovery failed. Either successful transport path must still be checked
by the actual spoken recall response.
End with the × button; verify no more reconnect occurs. Restore production
settings after the test (do not restart while a user call is active):

```sh
systemctl --user unset-environment FACEBOARD_GEMINI_RECONNECT_TEST
systemctl --user restart faceboard-gemini.service
```

Official API: https://aistudio.google.com/docs/live-api/session-management

## Search and open a web page

When the existing Surface browser opener (`~/.local/bin/surface-web-open`)
is installed, the adapter enables Google's built-in Search grounding.
Search can answer current public questions. At the end of a grounded
turn it displays the answer and the associated Google Search suggestions
on a private local page. It does not keep this page or search results
on disk. This is an audio API, not a logged-in browser account.

Say "ブラウザでYouTubeを開いて" to open a page. The adapter uses
the existing reviewed Surface browser opener, with a single validated
HTTP/HTTPS URL argument. It does not execute arbitrary commands, read
the opened page, click a link, or send a secret. An input audio
transcription is used only in memory to check that you asked to open a page.
With the reviewed Surface focus helper installed, say
「Faceboardに戻って」 or 「検索結果のタブに切り替えて」 to focus an
existing tab. The adapter does not open or reload that tab, or run an
arbitrary command. The displayed Google Search suggestions are preserved.
If you ask for a recipe, the board is instructed to show servings,
ingredient quantities, individual steps and cooking times instead of
only a short summary. Voice guidance stays concise and step-by-step.

Your Gemini project's Google Search quota and billing apply. Search
may require a paid plan depending on your account and Google limits.
No billing setting is changed by the adapter. Set
`FACEBOARD_GEMINI_SEARCH=0` in the optional service environment to turn
Search off. If a search-enabled connection fails before startup, the
next explicit microphone press uses voice-only mode until the service
is restarted. The display tells you when this happens.

- [Google Live API tool combinations](https://ai.google.dev/gemini-api/docs/live-tools#combine-tools)
- [Google Search grounding terms](https://ai.google.dev/gemini-api/docs/terms#grounding-with-google-search)

## Protocol

- [Gemini Live WebSocket guide](https://ai.google.dev/gemini-api/docs/live-api/get-started-websocket)
- [Gemini Live tool guide](https://ai.google.dev/gemini-api/docs/live-tools)

## Test

```sh
npm ci
npm test
npm run test:integration
npm pack --dry-run
```

Tests use synthetic audio and a local/fake Gemini peer. They do not
contact Google or use a real API key. A real audio call on the Surface
needs a user-provided key and a working microphone and speaker.

Speech recognition uses a Japanese language hint. Input pauses during
speaker playback to prevent feedback; a pause of at least one second
flushes the audio stream before listening resumes. This is not yet
full-duplex interruption.

## Source migration

This repository is the home of the Gemini voice adapter previously in
[Faceboard](https://github.com/freddiefujiwara/faceboard) under
`providers/gemini`. The first independent release starts at 0.1.3.
The program, private key location, service name and Faceboard HTTP API
are unchanged. Keep the older installed adapter until the npm release
is tested. Install only when the voice call has ended. Muse settings
and other providers are unchanged.

## Optional registered capabilities

The provider can discover the separate Faceboard Setup local capability
helper. Only installed and supported tools are enabled. The browser
controller must support the version 1 contract; older devices simply
have no read or registered login tool. A current finalized input voice
transcript must explicitly ask for the action. Registered HTTPS login
links stay local; the provider receives only success or failure.
Google Drive reads require a locally approved exact file name and an
explicit request. Drive tools are disabled while Google Search is on.
No data is read or sent by default. The Drive authorization flow and
real device browser implementation are not yet provided.

## Optional development fixture

When the private fixed `faceboard-dev-job` helper reports fixture mode,
and Google Search is disabled, the adapter offers submit, status and cancel
tools. Only an exact current spoken task and registered alias may be
submitted. The helper independently verifies its operator-approved task.
Task text goes through stdin and no API/GitHub key is inherited.
A job continues outside the voice session. A succeeded fixture job means its local README checks passed. It does not mean a GitHub PR was created or shell access was granted. A real development runner requires a separate reviewed authorization and isolation.

## Optional local README development

Faceboard Setup can install a separate local README worker. It does not
need the ze server. The operator must approve the exact repository, main
commit, task, model access and API cost before a job can start. The worker
changes only the approved public README. It does not run repository code.

With Google Search off, a new local helper can start the single
operator-approved job without speaking a repository or task name. Say
`開発開始` (start the approved development).
The adapter must receive proof of the final current user transcript.
A legacy explicit `finished:true` value can establish that transcript.
For the documented BidiGenerateContent activity and offset fields, the
adapter also accepts one input transcript segment only if exact start
and end offsets cover the sole observed audio activity interval of the
same pending tool call. A fixed three-second maximum starts when the
tool call arrives, not after another tool completes. A missing `finished` value by itself is never
proof. Interim transcription, gaps, multiple segments, unclear ordering,
questions, negation, interruption and repeated calls do not start a job.
The current Gemini model may not send all the required boundary fields;
in that case the gate refuses rather than inferring their meaning.
No API setup option or second paid model call is added.
Only one accepted start can be attempted per voice session; a new
explicit request in a new session is safe to retry because the worker
deduplicates the approval. No task or repository is inferred from audio.

The v2 helper is preferred when installed and must report the approved
start capability. An unsafe or unavailable v2 helper does not fall back
to an older helper. An older supported local worker may still require
the registered alias and exact approved task in the current speech.
The adapter can check or cancel the exact job ID. For diagnosis,
`gemini-dev-gate` reports only a fixed result code, never the transcript,
audio, tool inputs or credentials. `gemini-dev-wire` reports a bounded
sequence of fixed wire event categories (input flag present/absent,
input offset pair valid/missing-or-invalid, interim, activity start/end, tool call/cancellation, interruption,
turn/session end or timeout). No transcript text, offsets, IDs or audio
are recorded.

Cancellation prevents a pending helper call and suppresses its stale
tool response. If the local worker accepted a request before an
interruption, aborting the helper process does not undo that job.
The separate one-shot approval and durable worker status prevent an
automatic resubmission. Check the existing job instead of claiming
that it was rolled back.

See the official [Live API server message and transcription
contract](https://aistudio.google.com/api-reference/live).
The model's `turnComplete` marks its output turn completion; it is not
a user input final-transcription signal.
An `awaiting_review` status means the worker prepared a verified local
change. It is not a GitHub PR. The operator reviews the actual diff and
approves its digest separately. Only the trusted operator can publish.
After the PR is verified, the adapter can report its URL and published
status. The model never receives the GitHub token or a shell tool.

See the [Faceboard Setup local development guide](https://github.com/freddiefujiwara/faceboard-setup/tree/main/common/dev-local).

### Optional Live Interactions transport (preview)

The default remains the existing Bidi WebSocket provider. To test Google's
new Live Interactions WebSocket, set `FACEBOARD_GEMINI_TRANSPORT=interactions`
on the local Gemini service and restart that service when no call is active.
Unset it (or set `bidi`) to restore the default. The same private Gemini API
key and `gemini-live-1` model are used. The key is sent only in the server
WebSocket authentication header. Sessions use `store: false`. No connection
or recording starts until you press the microphone button. This preview
does not enable Google Search: use Bidi for its existing Search and
attribution behavior.

An approved development job requires a fresh user transcript start, explicit
final delta(s), and matching transcript stop, plus the exact existing voice
command. Missing or ambiguous evidence, interruptions, session boundaries
and repeated commands are rejected. The approved worker remains the
authority for repository/task scope and one-time execution. No job is
created by a partial transcript. The transport never reconnects an old
session with its pending authorization.

See [Google Live Interactions API](https://aistudio.google.com/docs/live-api/live-interactions)
and [pricing](https://aistudio.google.com/docs/pricing#gemini-live-1). The
endpoint is in beta. The loopback integration tests use a synthetic peer,
not Google's live service. Live availability and event ordering on a real
device still need verification.
One approval allows only one job.
When a user requests a Faceboard display, the Live transport keeps the grounded search result tab available, shows the actual spoken answer if no display tool succeeded, and focuses the Faceboard tab. Explicit tab-switch requests also have a local fallback when the model omits its function call. Display diagnostics contain fixed outcome codes only, never transcripts or URLs.

### On-device cooking timer (Bidi Live)

Say "5分タイマーお願いします", "タイマーの残りは？", or "タイマーを停止してください".
One timer can run at a time (1 second to 60 minutes). The local monotonic
timer continues after the voice call closes; it displays an elapsed caption
and plays a fixed alert sound from the device. It does not replace the recipe
board. The timer is in memory and does not survive a provider restart.
If native Gemini omits a timer tool call, an explicit matching transcript
can initiate the local timer on a complete speech transcript, or at turn completion.
A later matching model function call gets the same result without starting a duplicate timer.
Fixed outcome codes distinguish missing input, intent mismatch, and successful tool execution.
Ambiguous, negative or
unmatched requests cannot set a duration. The opt-in Interactions transport
does not advertise this timer yet.

The experimental opt-in media path can attempt a private per-call WebRTC echo-cancelled source and sink
using the current PipeWire/PulseAudio physical pair. When both are available
and the system audio defaults remain unchanged, speech is sent while Gemini
is playing audio. The server's interruption event stops queued playback.
The graph is removed on call close; missing echo cancellation falls back
to the previous half-duplex behavior rather than looping speaker audio.
Default calls use the verified half-duplex path until real microphone
and speaker signal tests confirm the experimental path.

After a successful search, a spoken home-tab request can return to the existing
local Faceboard tab when Gemini supplies a valid focus tool call but the separate
input transcript is missing or misrecognized. Fresh microphone speech is required.
Current-turn grounding, negative requests, and external destinations are excluded.
This does not relax the approval rules for timers, navigation to arbitrary URLs,
or development jobs.
