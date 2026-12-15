import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createNiftyClient, NiftyApiError, signNiftyWebhook, verifyNiftySignature } from "../src/nifty";

/** Nifty's webhook signature (developers.niftypm.com/docs/webhooks) and its REST client, against fakes only. */

const SECRET = "whsec_fake_secret_for_tests";
const BODY = '{"eventId":"e1","type":"message.created"}';
const NOW = 1_800_000_000_000;

describe("verifyNiftySignature", () => {
  test("the documented recipe: hex HMAC-SHA256 of `<t>.<raw body>` with the secret as given", () => {
    const t = NOW / 1000;
    const v1 = createHmac("sha256", SECRET).update(`${t}.${BODY}`).digest("hex");
    expect(verifyNiftySignature(SECRET, `t=${t},v1=${v1}`, BODY, NOW)).toBe(true);
    expect(signNiftyWebhook(SECRET, BODY, NOW)).toBe(`t=${t},v1=${v1}`);
  });

  test("other bytes, another secret, an old timestamp or a broken header fail", () => {
    const header = signNiftyWebhook(SECRET, BODY, NOW);
    expect(verifyNiftySignature(SECRET, header, `${BODY} `, NOW)).toBe(false);
    expect(verifyNiftySignature("whsec_other", header, BODY, NOW)).toBe(false);
    expect(verifyNiftySignature(SECRET, header, BODY, NOW + 301_000)).toBe(false);
    expect(verifyNiftySignature(SECRET, null, BODY, NOW)).toBe(false);
    expect(verifyNiftySignature(SECRET, "t=abc,v1=zz", BODY, NOW)).toBe(false);
    expect(verifyNiftySignature("", header, BODY, NOW)).toBe(false);
  });
});

describe("createNiftyClient", () => {
  test("sends the token as a bearer and a comment with its task", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return Response.json({ id: "msg_1" }, { status: 201 });
    }) as unknown as typeof fetch;
    const id = await createNiftyClient("nft_user_fake", fake).comment("task_1", "Done.", "k1");
    expect(id).toBe("msg_1");
    expect(seen[0]?.url).toBe("https://openapi.niftypm.com/api/v3/messages");
    const headers = new Headers(seen[0]?.init.headers);
    expect(headers.get("authorization")).toBe("Bearer nft_user_fake");
    expect(headers.get("idempotency-key")).toBe("k1");
    expect(JSON.parse(String(seen[0]?.init.body))).toEqual({ taskId: "task_1", text: "Done." });
  });

  test("an error status throws with it; deleting a webhook that's gone is fine", async () => {
    const fake = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
    const client = createNiftyClient("nft_user_fake", fake);
    await expect(client.me()).rejects.toBeInstanceOf(NiftyApiError);
    await client.deleteWebhook("wh_1");
  });
});
