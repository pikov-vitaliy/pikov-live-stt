import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";

import { isElsewhere, Program, PROTOCOL, programAddress, Refused } from "../program.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

/** A server that answers from a list and keeps what it was asked. */
async function server(...answers) {
  const asked = [];
  const listening = createServer((request, response) => {
    const body = [];
    request.on("data", (part) => body.push(part)).on("end", () => {
      asked.push({ method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(body) });
      const [status, answer] = answers.shift();
      response.writeHead(status).end(JSON.stringify(answer));
    });
  });
  await new Promise((resolve) => listening.listen(0, "127.0.0.1", resolve));
  return { asked, address: `http://127.0.0.1:${listening.address().port}`, close: () => new Promise((resolve) => { listening.close(resolve); listening.closeAllConnections(); }) };
}

const RECORDING = { phase: "recording", paused: false, on: [true, true], seconds: 0, clock: 7 };

test("a recording is opened and its sound carries the key, the place and both sides", async () => {
  const there = await server([200, { protocol: PROTOCOL }], [200, { key: "k", ...RECORDING }], [200, RECORDING], [200, RECORDING]);
  try {
    const program = new Program({ address: there.address, access: "secret" });
    await program.start({ title: "Plan", microphone: true }, () => assert.equal(there.asked.length, 1, "after the greeting"));
    assert.equal(there.asked[0].headers["x-access"], "secret");
    const piece = (from, tab, microphone) => ({ from, tab: new Int16Array([tab]), microphone: microphone && new Int16Array([microphone]) });
    await program.sound([piece(5, 1, 3), piece(6, 2, 4)], 1200);
    await program.sound([piece(7, 9, null)]);
    assert.deepEqual(there.asked.map(({ method, url }) => `${method} ${url}`), ["POST /hello", "POST /start", "POST /sound", "POST /sound"]);
    assert.deepEqual(JSON.parse(there.asked[1].body), { title: "Plan", system: true, microphone: true });
    const [, , both, tab] = there.asked;
    assert.deepEqual([both.headers["x-key"], both.headers["x-from"], both.headers["x-microphone"], both.headers["x-at"]], ["k", "5", "1", "1200"]);
    assert.deepEqual([...both.body], [1, 0, 2, 0, 3, 0, 4, 0]);
    assert.deepEqual([tab.headers["x-from"], tab.headers["x-microphone"], ...tab.body], ["7", undefined, 9, 0]);
  } finally {
    await there.close();
  }
});

test("another version, a refusal and a program that is not there are told apart", async () => {
  const there = await server([200, { protocol: PROTOCOL + 1 }], [200, { protocol: PROTOCOL - 1 }], [400, { error: "busy" }]);
  const program = new Program({ address: there.address });
  await assert.rejects(program.start({}), /extension is older/);
  await assert.rejects(program.start({}), /program is older/);
  await assert.rejects(program.alive(), (error) => error instanceof Refused && error.message === "busy");
  await there.close();
  await assert.rejects(program.alive(), (error) => !(error instanceof Refused) && /does not answer/.test(error.message));
});

test("a broken answer does not count as a stored sound", async () => {
  const broken = [{ on: undefined }, { on: [true, null] }, { paused: null }, { seconds: -1 }, { seconds: null }, { seconds: "1" }, { clock: undefined }].map((part) => [200, { ...RECORDING, ...part }]);
  const there = await server(...broken, [200, null], [200, { ready: true }], [200, { ready: true, turns: [null] }], [200, { ready: true, turns: [{ text: "A", start: 1 }] }], [200, { ready: "true", turns: [] }]);
  const program = new Program({ address: there.address });
  const unclear = (error) => !(error instanceof Refused);
  for (const _ of broken) await assert.rejects(program.sound([{ from: 0, tab: new Int16Array([1]) }], 0), unclear);
  await assert.rejects(program.order({ order: "finish" }), unclear);
  for (let i = 0; i < 3; i += 1) await assert.rejects(program.text(), unclear);
  assert.equal((await program.text()).ready, false);
  assert.equal(there.asked.length, 12);
  await there.close();
});

test("an address is taken only without anything beside it", () => {
  assert.equal(programAddress(" http://localhost:47610/ "), "http://localhost:47610");
  for (const address of ["", "https://127.0.0.1:1", "ftp://x", "http://127.0.0.1:1/path", "http://a:b@127.0.0.1", "http://127.0.0.1/?a", "http://127.0.0.1/#a"]) {
    assert.throws(() => programAddress(address), /Enter an address/, address);
  }
  assert.deepEqual(["http://127.0.0.1:1", "http://localhost", "http://192.168.5.1:47611", "http://127.0.0.1.example.com"].map(isElsewhere), [false, false, true, true]);
});

test("the extension and the program know each other", async () => {
  const manifest = JSON.parse(read("../manifest.json")), tab = read("../../desktop/src/tab.rs"), app = read("../../desktop/src/app.rs");
  // Chrome makes the number of an extension from its key.
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.from(manifest.key, "base64")));
  const number = [...hash.slice(0, 16)].flatMap((byte) => [byte >> 4, byte & 15]).map((half) => String.fromCharCode(97 + half)).join("");
  assert.ok(tab.includes(`"chrome-extension://${number}"`), number);
  assert.ok(tab.includes(`PROTOCOL: u64 = ${PROTOCOL};`));
  assert.match(app, /47_?610/);
  assert.equal(manifest.version, /^version = "(.+)"/m.exec(read("../../desktop/Cargo.toml"))[1]);
});
