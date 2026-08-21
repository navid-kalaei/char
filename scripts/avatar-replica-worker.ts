// Second "replica" for the cross-replica avatar test (avatar-replica-tests.ts).
// A separate OS process with its OWN memory + DB connection: it can only see the
// blob the parent wrote through SHARED Postgres, never in-process state. This is
// the exact fragility-audit #16 bug — an upload on replica A that a GET on
// replica B could not see when blobs lived on local disk.
//
// On each "read" command it reads a character avatar (by hash) and a persona
// avatar (by user + id) through the real store functions and returns their bytes
// as hex, so the parent can assert byte-equality. Results go back via process.send().

import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();

async function main() {
  const store = await import("../src/lib/characters/character-store.ts");
  const personas = await import("../src/lib/personas/personas.ts");

  process.send?.({ ready: true });
  process.on("message", async (m: unknown) => {
    const msg = m as {
      cmd?: string;
      charHash?: string;
      personaUserId?: string;
      personaRef?: string;
    };
    if (msg?.cmd === "read") {
      try {
        const char = msg.charHash ? await store.getAvatar(msg.charHash) : null;
        const persona =
          msg.personaUserId && msg.personaRef
            ? await personas.readAvatar(msg.personaUserId, msg.personaRef)
            : null;
        process.send?.({
          charHex: char ? char.toString("hex") : null,
          personaHex: persona ? persona.toString("hex") : null,
        });
      } catch (err) {
        process.send?.({ error: String(err) });
      }
    } else if (msg?.cmd === "bye") {
      process.exit(0);
    }
  });
}

main().catch((err) => {
  process.send?.({ fatal: String(err) });
  process.exit(1);
});
