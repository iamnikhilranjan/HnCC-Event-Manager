import { expect, test } from "vitest";
import { readInvitation } from "./Invite";

test("recognizes the recovery email callback and existing recovery links", () => {
  expect(readInvitation({
    pathname: "/accept-invite",
    hash: "#token_hash=hashed&type=recovery",
  })).toEqual({ tokenHash: "hashed", type: "recovery" });
  expect(readInvitation({
    pathname: "/",
    hash: "#access_token=session&type=recovery",
  })).toEqual({ accessToken: "session" });
  expect(readInvitation({ pathname: "/", hash: "" })).toBeUndefined();
});
