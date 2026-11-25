const test = require("node:test");
const assert = require("node:assert/strict");

test("parseCorsOrigins allows private LAN Admin tabs", async (t) => {
  // Isolate config before requiring socketServer (reads env at load).
  process.env.SOCKET_CORS_ORIGINS =
    "http://localhost:5174,https://wellnessadmin-development.developmentalphawizz.com";

  // Fresh require path after env set
  delete require.cache[require.resolve("../Socket/socketServer")];
  delete require.cache[require.resolve("../config")];
  delete require.cache[require.resolve("../config/index.js")];

  const { parseCorsOrigins, isPrivateLanHostname } = require("../Socket/socketServer");

  assert.equal(isPrivateLanHostname("192.168.1.59"), true);
  assert.equal(isPrivateLanHostname("10.0.0.2"), true);
  assert.equal(isPrivateLanHostname("example.com"), false);

  const originCheck = parseCorsOrigins();
  assert.equal(typeof originCheck, "function");

  await new Promise((resolve, reject) => {
    originCheck("http://192.168.1.59:5174", (err, ok) => {
      try {
        assert.equal(err, null);
        assert.equal(ok, true);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
  });

  await new Promise((resolve, reject) => {
    originCheck("http://localhost:5174", (err, ok) => {
      try {
        assert.equal(err, null);
        assert.equal(ok, true);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
  });

  await new Promise((resolve, reject) => {
    originCheck("https://evil.example", (err, ok) => {
      try {
        assert.equal(err, null);
        assert.equal(ok, false);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
  });
});
