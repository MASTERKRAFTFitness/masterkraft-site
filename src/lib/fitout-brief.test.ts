// What is worth pinning about the brief is the SUMMARY, because it is the only
// thing that reaches HubSpot. Every qualification answer rides in one `message`
// field (see the note at the top of fitout-brief.ts), so a regression here is a
// sales team reading a blank enquiry, not a cosmetic bug.
import { describe, it, expect } from "vitest";
import {
  attributionLines,
  attributionQuery,
  briefAttribution,
  briefHubspotFields,
  briefLines,
  briefPropertyFields,
  briefSummary,
  emptyBrief,
  humanBytes,
  type FitoutBrief,
} from "@/lib/fitout-brief";
import { ENQUIRY_KIND, portalEnquiryType } from "@/lib/enquiry-type";

const full: FitoutBrief = {
  ...emptyBrief,
  projectType: "Commercial Gym",
  stage: "Ready to quote",
  floorArea: "420",
  areaUnit: "m²",
  ceilingHeight: "3.6",
  heightUnit: "m",
  obstacles: ["Structural pillars", "Low pipes or ducting"],
  zones: ["Free weights", "Rigs and racks"],
  branding: "I'd like custom branded",
  budget: "$50k - $150k",
  timeline: "1-3 months",
  firstName: "Dana",
  lastName: "Whitlock",
  company: "Northside Strength",
  email: "dana@northsidestrength.com.au",
  phone: "0400 111 222",
  postcode: "3121",
  message: "Second level, goods lift only.",
};

describe("briefLines", () => {
  it("renders every answered field with its label", () => {
    const lines = briefLines(full, [{ filename: "plan.pdf", size: 2_100_000 }]);
    expect(lines).toEqual([
      ["Fitout type", "Commercial Gym"],
      ["Project stage", "Ready to quote"],
      ["Floor area", "420 m²"],
      ["Ceiling height", "3.6 m"],
      ["Obstacles", "Structural pillars, Low pipes or ducting"],
      ["Zones wanted", "Free weights, Rigs and racks"],
      ["Branding", "I'd like custom branded"],
      ["Budget", "$50k - $150k"],
      ["Timeline", "1-3 months"],
      ["Postcode", "3121"],
      ["Floor plans", "plan.pdf (2.0 MB)"],
      ["Notes", "Second level, goods lift only."],
    ]);
  });

  // Steps 2-4 are all skippable on purpose - someone "gathering concepts" should
  // be able to reach the contact step in two taps. A summary that padded the
  // skipped answers with "-" would bury the two they did give.
  it("drops skipped answers instead of padding them", () => {
    const lines = briefLines({ ...emptyBrief, projectType: "PT Studio", stage: "Gathering concepts" });
    expect(lines).toEqual([
      ["Fitout type", "PT Studio"],
      ["Project stage", "Gathering concepts"],
    ]);
  });

  // The unit is a select that always has a value, so on its own it means nothing.
  it("omits a dimension that is only a unit", () => {
    const lines = briefLines({ ...emptyBrief, areaUnit: "sq ft", heightUnit: "ft" });
    expect(lines).toEqual([]);
  });
});

describe("briefSummary", () => {
  it("is plain text, one labelled answer per line", () => {
    const summary = briefSummary({ ...emptyBrief, projectType: "PT Studio", budget: "Under $10k" });
    expect(summary).toBe("Fitout type: PT Studio\nBudget: Under $10k");
  });
});

describe("briefHubspotFields", () => {
  // A completed brief is qualification, not a signup, so it enters the funnel as
  // an MQL rather than a bare Lead. The value is HubSpot's internal one; the
  // label "MQL" would be accepted with a 2xx and stored as nothing.
  it("files the brief as a marketing qualified lead", () => {
    const stage = briefHubspotFields(full).find((f) => f.name === "lifecyclestage")!.value;
    expect(stage).toBe("marketingqualifiedlead");
  });

  it("sends only the properties the portal already defines", () => {
    const names = briefHubspotFields(full).map((f) => f.name);
    expect(names).toEqual([
      "firstname",
      "lastname",
      "email",
      "phone",
      "company",
      "enquiry_type",
      "lifecyclestage",
      "message",
    ]);
  });

  // HubSpot rejects the WHOLE submission on an unknown property, so the brief
  // has to arrive inside `message` rather than as fields of its own.
  it("carries the qualification answers inside message", () => {
    const message = briefHubspotFields(full).find((f) => f.name === "message")!.value;
    expect(message).toContain("Floor area: 420 m²");
    expect(message).toContain("Branding: I'd like custom branded");
    expect(message).toContain("Timeline: 1-3 months");
  });

  // Asserted against the shared constant, NOT a literal copy. This test used to
  // hardcode "A fit-out solution" and passed happily for as long as it existed,
  // while HubSpot silently discarded that value on every submission - a literal
  // duplicated into a test proves the duplication, not the correctness. The real
  // option list is pinned once, in enquiry-type.test.ts.
  it("files the lead against the fitout funnel", () => {
    const type = briefHubspotFields(full).find((f) => f.name === "enquiry_type")!.value;
    expect(type).toBe(portalEnquiryType(ENQUIRY_KIND.fitout));
  });
});

describe("briefPropertyFields", () => {
  // These must match the Instagram lead form's HubSpot properties name for name,
  // or the two paths can't be counted in one "qualified" list.
  it("sends the five lead-form answers as fitout_* properties", () => {
    expect(briefPropertyFields(full)).toEqual([
      { name: "fitout_project_type", value: "Commercial Gym" },
      { name: "fitout_stage", value: "Ready to quote" },
      { name: "fitout_branding", value: "I'd like custom branded" },
      { name: "fitout_budget", value: "$50k - $150k" },
      { name: "fitout_timeline", value: "1-3 months" },
    ]);
  });

  // HubSpot rejects an unknown dropdown value, so one stray answer would cost
  // every property on the brief. Skipped and off-list answers are left out.
  it("leaves out answers that are blank or not one of the options", () => {
    const fields = briefPropertyFields({ ...full, stage: "", budget: "a lot" });
    expect(fields.map((f) => f.name)).toEqual([
      "fitout_project_type",
      "fitout_branding",
      "fitout_timeline",
    ]);
  });

  it("stays out of the fields that must always land", () => {
    const names = briefHubspotFields(full).map((f) => f.name);
    expect(names.some((n) => n.startsWith("fitout_"))).toBe(false);
  });
});

describe("briefAttribution", () => {
  const ad =
    "?utm_source=instagram&utm_medium=paid_social&utm_campaign=fitout_3d&utm_content=C1&fbclid=IwAR0abc";

  it("reads the UTM tags and notes the Meta click", () => {
    expect(briefAttribution(ad)).toEqual({
      source: "instagram",
      medium: "paid_social",
      campaign: "fitout_3d",
      content: "C1",
      term: "",
      clickFrom: "Meta",
    });
  });

  it("is empty for a visitor who arrived untagged", () => {
    const a = briefAttribution("");
    expect(attributionLines(a)).toEqual([]);
    expect(attributionQuery(a)).toBe("");
  });

  it("cleans what the client sent before it reaches the CRM", () => {
    const a = briefAttribution(`?utm_source=${"x".repeat(500)}&utm_medium=a%0Ab`);
    expect(a.source).toHaveLength(100);
    expect(a.medium).toBe("ab");
  });

  it("rebuilds only the UTM tags for HubSpot's page URL, never the click id", () => {
    const q = attributionQuery(briefAttribution(ad));
    expect(q).toBe(
      "?utm_source=instagram&utm_medium=paid_social&utm_campaign=fitout_3d&utm_content=C1"
    );
    expect(q).not.toContain("fbclid");
  });

  it("lands in HubSpot's message after the brief", () => {
    const fields = briefHubspotFields(full, [], briefAttribution(ad));
    const message = fields.find((f) => f.name === "message")!.value;
    expect(message).toContain("Fitout type: Commercial Gym");
    expect(message).toMatch(/\n\nSource: instagram \/ paid_social\nCampaign: fitout_3d\nAd: C1\nAd click: Meta$/);
  });

  it("leaves the message untouched for an untagged visitor", () => {
    expect(briefHubspotFields(full, [], briefAttribution(""))).toEqual(briefHubspotFields(full));
  });
});

describe("humanBytes", () => {
  it("scales the unit to the size", () => {
    expect(humanBytes(512)).toBe("512 B");
    expect(humanBytes(2048)).toBe("2 KB");
    expect(humanBytes(5_400_000)).toBe("5.1 MB");
  });
});
