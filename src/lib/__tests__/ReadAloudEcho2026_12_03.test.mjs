// Read-aloud echo guard. Lines below are from a real interview on Windows
// (2026-12-03, earphones, local Parakeet): the voice reading an answer came back
// through system-audio loopback as the interviewer, with transcription slips.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEchoGuard } from '../readAloudEcho.mjs';

/** The guard's assumptions (readAloudEcho.mjs): the slowest voice, and the transcriber's lag. */
const MS_PER_CHAR = 110;
const TAIL_MS = 12000;

/** The whole segment is the voice, so main drops it. */
const isEcho = (guard, text) => guard.withoutEcho(text) === '';

const ANSWER = "I'd start with the Palo Alto traffic logs to confirm whether the session is matching the expected rule, identify the application, and check the session end reason. Then I'd validate NAT, routing, the return path, DNS, and any security profiles such as URL filtering or threat prevention.";

const clocked = () => {
    let t = 1_000_000;
    const guard = createEchoGuard({ now: () => t });
    return { guard, advance: (ms) => { t += ms; } };
};

test('the voice read back through loopback is an echo, transcription slips and all', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(ANSWER);
    advance(6000);
    assert.equal(isEcho(guard, "I'd start with Apollo Alto traffic logs to confirm whether the session is matching the expected rule, identify the application, and check the session end reason. Then I'd validate NAT routing the return path DNS."), true);
    assert.equal(isEcho(guard, 'S and any security profiles such as URL filtering or threat prevention.'), true, 'a partial segment from mid-answer');
});

test('a real follow-up on the same topic is kept', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(ANSWER);
    advance(3000);
    assert.equal(isEcho(guard, 'So how are you going to identify whether the firewall or your upstream network is dropping the packets?'), false);
    assert.equal(isEcho(guard, 'And what about the commands we were going to use?'), false);
    assert.equal(isEcho(guard, 'In this case scenario itself, what happens if your two NAT rules match the same traffic?'), false);
});

test('short replies are never dropped, even when the answer contains them', () => {
    const { guard } = clocked();
    guard.noteSpoken('Okay, thank you. That makes sense.');
    assert.equal(isEcho(guard, 'Okay, thank you.'), false);
});

test('nothing spoken: nothing is an echo', () => {
    const { guard } = clocked();
    assert.equal(isEcho(guard, ANSWER), false);
});

test('once the speech and the transcriber tail are over, the same words are the interviewer again', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(ANSWER);
    advance(ANSWER.length * MS_PER_CHAR + TAIL_MS + 1);
    assert.equal(isEcho(guard, ANSWER), false);
});

test('text queued behind a long utterance stays an echo until after that utterance is spoken', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(ANSWER);
    const tail = 'Then I would retest the application and document the change afterward for the audit trail.';
    guard.noteSpoken(tail);
    // The tail starts playing only after ANSWER, well past its own length + margin.
    advance(ANSWER.length * MS_PER_CHAR + 4000);
    assert.equal(isEcho(guard, tail), true);
});

test("the voice's own clarifying question is an echo, not a question to answer", () => {
    const { guard, advance } = clocked();
    guard.noteSpoken('Would you like me to focus on the migration approach or on how I won stakeholder approval for the project?');
    advance(5000);
    assert.equal(isEcho(guard, 'Would you like me to focus on the migration approach or on how I won stakeholder approval?'), true);
});

test('an interviewer cutting in over the voice keeps their words', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(ANSWER);
    advance(5000);
    // The transcriber put the voice's words and the interruption in one segment.
    assert.equal(guard.withoutEcho('identify the application, and check the session end reason. Okay, but how would you handle asymmetric routing?'),
        'Okay, but how would you handle asymmetric routing?');
    assert.equal(guard.withoutEcho("Sorry, can I stop you there. Then I'd validate NAT, routing, the return path, DNS, and any security profiles such as URL filtering"),
        'Sorry, can I stop you there.');
});

test('a few unmatched words at the edge of an echo are transcription slips, not the interviewer', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(ANSWER);
    advance(5000);
    assert.equal(guard.withoutEcho('Uh the Palo Alto traffic logs to confirm whether the session is matching'), '');
});

test('a long pause does not let the rest of the answer through as the interviewer', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(ANSWER);
    advance(2000);
    guard.noteVoice('paused');
    advance(10 * 60_000);
    guard.noteVoice('playing');
    advance(TAIL_MS);
    assert.equal(isEcho(guard, 'and any security profiles such as URL filtering or threat prevention'), true);
    assert.equal(guard.speaking(), true);
});

test('a stopped answer is no longer echo once the transcriber has caught up, and the next one starts now', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(ANSWER);
    advance(3000);
    guard.noteVoice('stopped');
    advance(2000);
    assert.equal(isEcho(guard, 'to confirm whether the session is matching the expected rule'), true, 'still on its way out of the transcriber');
    advance(TAIL_MS - 2000 + 1);
    assert.equal(isEcho(guard, 'to confirm whether the session is matching the expected rule'), false);
    assert.equal(guard.speaking(), false);
    const next = 'I would check the routing table on both firewalls first.';
    guard.noteSpoken(next);
    advance(next.length * MS_PER_CHAR + 4000);
    assert.equal(isEcho(guard, next), true, 'not queued behind the answer that was stopped');
});

test('stopping while paused ends the windows from the pause, not from the stop', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(ANSWER);
    advance(2000);
    guard.noteVoice('paused');
    advance(60_000);
    guard.noteVoice('stopped');
    assert.equal(guard.speaking(), false);
    guard.noteVoice('playing');
    assert.equal(guard.speaking(), false, 'playing after a stop restores nothing');
});

test('an early sentence stays an echo while the rest of the answer is still being spoken', () => {
    // 2026-12-10 practice interview: the first sentence came back from the
    // transcriber ~16 s after the answer, after its own window had closed.
    const { guard, advance } = clocked();
    const first = 'I agree on the scope and framework with the client, usually NIST CSF.';
    guard.noteSpoken(first);
    guard.noteSpoken(ANSWER);
    advance(first.length * MS_PER_CHAR + TAIL_MS + 4000);
    assert.equal(isEcho(guard, 'I agree on the scope and framework with the client, usually NIST CSF,'), true);
});

test('a stopped answer is not kept alive by the next one', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(ANSWER);
    advance(3000);
    guard.noteVoice('stopped');
    guard.noteSpoken('I would check the routing table on both firewalls first, then the NAT rules, then the logs.');
    advance(TAIL_MS + 1);
    assert.equal(isEcho(guard, 'to confirm whether the session is matching the expected rule'), false);
});

// 2026-12-10 interview: with pauses at commas and full stops, the transcriber
// returned the voice in pieces under four words, and What to Answer answered
// "For example." and "Assigned Remediation Work" as the interviewer's question.
const NORTHWIND = "At Northwind, I'm a Senior Cyber Security Engineer, and a big part of my role is leading delivery. For example, on vulnerability management, I use Qualys, track whether fixes are meeting agreed deadlines, and report progress. It shows what comes first, who owns it, and when it's due. At Contoso, I assigned remediation work across onsite and offshore analysts.";

test('short pieces of the spoken answer are echo', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(NORTHWIND);
    advance(4000);
    for (const piece of ['At Northwind', 'For example.', 'On vulnerability management', 'Who owns it?', 'Assigned Remediation Work', 'I use Qualys.']) {
        assert.equal(isEcho(guard, piece), true, piece);
    }
});

test('a short line that is not a run of the answer, or is only reply words, is kept', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(NORTHWIND);
    advance(4000);
    for (const line of ['How many people?', 'Where was that?', 'Okay.', 'Yes.', 'What', 'Mm-hmm.', 'Northwind uses Qualys?']) {
        assert.equal(isEcho(guard, line), false, line);
    }
});

test('short pieces are the interviewer again once the voice and its tail are over', () => {
    const { guard, advance } = clocked();
    guard.noteSpoken(NORTHWIND);
    advance(NORTHWIND.length * MS_PER_CHAR + TAIL_MS + 1);
    assert.equal(isEcho(guard, 'For example.'), false);
});
