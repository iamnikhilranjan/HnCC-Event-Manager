import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  isSnsUrl, parseSnsMessage, sesFeedback, stringToSign, verifySnsSignature, type SnsMessage,
} from "../../../packages/shared/snsVerify";

// Signed with a throwaway key; only its self-signed certificate is kept.
const fixture = (name: string) => readFileSync(new URL(`../../../tests/fixtures/${name}`, import.meta.url), "utf8");
const message = parseSnsMessage(JSON.parse(fixture("sns-notification.json")))!;
const certificate = fixture("sns-test-cert.pem");

describe("SNS verification", () => {
  test("accepts a correctly signed notification", async () => {
    expect(message).toBeDefined();
    expect(await verifySnsSignature(message, certificate)).toBe(true);
  });

  test("rejects any change to a signed field", async () => {
    const tampered: SnsMessage = { ...message, Message: message.Message.replace("Permanent", "Transient") };
    expect(await verifySnsSignature(tampered, certificate)).toBe(false);
    expect(await verifySnsSignature({ ...message, TopicArn: `${message.TopicArn}x` }, certificate)).toBe(false);
  });

  test("builds the canonical string with optional Subject", () => {
    expect(stringToSign({ ...message, Subject: "Hi" })).toContain("Subject\nHi\nTimestamp\n");
    expect(stringToSign(message)).not.toContain("Subject");
  });

  test("only trusts SNS-hosted URLs", () => {
    expect(isSnsUrl("https://sns.ap-south-1.amazonaws.com/cert.pem", ".pem")).toBe(true);
    expect(isSnsUrl("https://sns.ap-south-1.amazonaws.com.evil.test/cert.pem", ".pem")).toBe(false);
    expect(isSnsUrl("http://sns.ap-south-1.amazonaws.com/cert.pem", ".pem")).toBe(false);
    expect(isSnsUrl("https://evil.test/sns.ap-south-1.amazonaws.com/cert.pem", ".pem")).toBe(false);
    expect(isSnsUrl("https://sns.ap-south-1.amazonaws.com/cert.txt", ".pem")).toBe(false);
  });

  test("rejects malformed messages", () => {
    expect(parseSnsMessage({ ...message, Type: "Other" })).toBeUndefined();
    expect(parseSnsMessage({ ...message, SignatureVersion: "3" })).toBeUndefined();
    expect(parseSnsMessage({ ...message, Type: "SubscriptionConfirmation" })).toBeUndefined();
  });

  test("maps SES events to feedback", () => {
    expect(sesFeedback(message.Message)).toEqual({ messageId: "0109018f-test-message", type: "Bounce", bounceType: "Permanent" });
    expect(sesFeedback(JSON.stringify({ notificationType: "Complaint", mail: { messageId: "m" } })))
      .toEqual({ messageId: "m", type: "Complaint", bounceType: null });
    expect(sesFeedback(JSON.stringify({ eventType: "Send", mail: { messageId: "m" } }))).toBeUndefined();
  });
});
