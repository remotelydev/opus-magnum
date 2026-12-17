import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "./config.js";
import type { PostCallData, PostCallEvent } from "./elevenlabs-webhook.js";
import { visitChangeAlert, visitChangeAsked, VISIT_CHANGE_NAME } from "./visit-change-alert.js";

const config = loadConfig();

const greeting = "Dzień dobry, tu DentaPlus Poddębice. Jestem Ola, wirtualna asystentka.";

// The call of 15.12: the caller asks to cancel and the call ends while the agent starts answering.
function call(turns: Record<string, unknown>[], vars: Record<string, unknown> = {}): PostCallEvent & { data: PostCallData & { metadata: { phone_call: Record<string, string> } } } {
  return {
    type: "post_call_transcription",
    data: {
      conversation_id: "conv_1",
      transcript: [{ role: "agent", message: greeting, time_in_call_secs: 0 }, ...turns] as PostCallData["transcript"],
      metadata: { phone_call: { external_number: "+48693000111", agent_number: "+48690512141" } },
      conversation_initiation_client_data: {
        dynamic_variables: { system__caller_id: "+48693000111", system__called_number: "+48690512141", ...vars },
      },
    },
  };
}

const cutOff = [
  { role: "user", message: "Chciałbym odwołać dzisiejszą wizytę na godzinę dwunastą do doktor Podgórskiej.", time_in_call_secs: 17 },
  { role: "agent", message: "Rozumiem, chciałbyś...", time_in_call_secs: 25 },
];

describe("callback request after a call that left a visit change undone", () => {
  it("recognises cancelling and moving in the caller's words, with or without Polish letters", () => {
    assert.equal(visitChangeAsked(["Chciałbym odwołać wizytę"]), "cancel");
    assert.equal(visitChangeAsked(["chce odwolac wizyte"]), "cancel");
    assert.equal(visitChangeAsked(["Jutro nie przyjdę, jestem chory"]), "cancel");
    assert.equal(visitChangeAsked(["Czy mogę przełożyć wizytę na piątek?"]), "move");
    assert.equal(visitChangeAsked(["chciałabym zmienić termin"]), "move");
    assert.equal(visitChangeAsked(["Chciałbym się umówić na przegląd"]), null);
  });

  it("sends an urgent callback request when the call ended before anything was cancelled", () => {
    const ticket = visitChangeAlert(config, call(cutOff));
    assert.ok(ticket);
    assert.equal(ticket.locationId, "poddebice");
    assert.equal(ticket.category, "callback");
    assert.equal(ticket.phone, "+48693000111");
    assert.equal(ticket.name, VISIT_CHANGE_NAME);
    assert.equal(ticket.urgent, true);
    assert.match(ticket.slot, /odwołać/);
  });

  it("finds the site by the agent's greeting when the dialled number is missing", () => {
    const event = call(cutOff, { system__called_number: undefined });
    delete (event.data.metadata.phone_call as { agent_number?: string }).agent_number;
    assert.equal(visitChangeAlert(config, event)?.locationId, "poddebice");
  });

  it("sends nothing when the visit was cancelled or reception already got a request", () => {
    const cancelled = call([
      ...cutOff,
      { role: "agent", message: null, tool_results: [{ tool_name: "odwolaj_wizyte", is_error: false, result_value: '{"ok":true,"sms":"sent"}' }] },
    ]);
    assert.equal(visitChangeAlert(config, cancelled), null);
    const ticket = call([
      { role: "user", message: "Chcę przełożyć wizytę" },
      { role: "agent", message: null, tool_results: [{ tool_name: "wyslij_zgloszenie", is_error: false, result_value: '{"ok":true,"ticket":"#12"}' }] },
    ]);
    assert.equal(visitChangeAlert(config, ticket), null);
  });

  it("still sends one when the cancel tool failed", () => {
    const failed = call([
      ...cutOff,
      { role: "agent", message: null, tool_results: [{ tool_name: "odwolaj_wizyte", is_error: true, result_value: '{"error":"horarium_failed"}' }] },
    ]);
    assert.ok(visitChangeAlert(config, failed));
  });

  it("sends nothing for other calls, a hidden number or another event", () => {
    assert.equal(visitChangeAlert(config, call([{ role: "user", message: "Jakie macie godziny otwarcia?" }])), null);
    const hidden = call(cutOff, { system__caller_id: "anonymous" });
    delete (hidden.data.metadata.phone_call as { external_number?: string }).external_number;
    assert.equal(visitChangeAlert(config, hidden), null);
    assert.equal(visitChangeAlert(config, { type: "post_call_audio", data: {} }), null);
  });
});
