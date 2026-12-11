/// <reference types="vitest/globals" />
import { scrubEvent, scrubString, scrubUrl, redactEmails } from "./scrub";

const TOKEN = "AbC123_-tokenSECRET";

describe("scrubString — token path segments", () => {
  it.each([
    [`/shared/${TOKEN}`, "/shared/:token"],
    [`/invite/${TOKEN}`, "/invite/:token"],
    [
      `/api/v1/invitations/${TOKEN}/accept`,
      "/api/v1/invitations/:token/accept",
    ],
    [
      `https://shtabtravel.vercel.app/shared/${TOKEN}`,
      "https://shtabtravel.vercel.app/shared/:token",
    ],
    [`/shared/${TOKEN}?x=1`, "/shared/:token?x=1"],
    [`/invite/${TOKEN}/`, "/invite/:token/"],
  ])("rewrites %s", (input, expected) => {
    expect(scrubString(input)).toBe(expected);
  });

  it("rewrites every occurrence in free text (elements chain, text)", () => {
    const s = `a:href="/shared/${TOKEN}" and /invite/${TOKEN}`;
    const out = scrubString(s);
    expect(out).not.toContain(TOKEN);
    expect(out).toContain('href="/shared/:token"');
  });

  it("rewrites URL-encoded paths", () => {
    expect(scrubString(`%2Finvite%2F${TOKEN}`)).toBe("%2Finvite%2F:token");
  });

  it("leaves unrelated paths untouched", () => {
    expect(scrubString("/trips/abc/itinerary")).toBe("/trips/abc/itinerary");
    expect(scrubString("shared trip")).toBe("shared trip");
  });
});

describe("scrubString — sensitive query params", () => {
  it.each([
    "redirect",
    "next",
    "code",
    "token",
    "token_hash",
    "access_token",
    "refresh_token",
  ])("removes the value of %s", (name) => {
    const out = scrubString(`/x?a=1&${name}=SECRETVALUE&b=2`);
    expect(out).not.toContain("SECRETVALUE");
    expect(out).toBe(`/x?a=1&${name}=&b=2`);
  });

  it("removes the redirect value that embeds an invite token (login redirect)", () => {
    const out = scrubString(`https://x.app/login?redirect=/invite/${TOKEN}`);
    expect(out).toBe("https://x.app/login?redirect=");
  });

  it("removes next= with an encoded invite path (auth callback)", () => {
    const out = scrubString(
      `https://x.app/auth/callback?next=%2Finvite%2F${TOKEN}&code=oauthcode`
    );
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain("oauthcode");
  });

  it("removes OAuth code on a first-position param", () => {
    expect(scrubString("https://x.app/auth/callback?code=abc")).toBe(
      "https://x.app/auth/callback?code="
    );
  });

  it("does not touch lookalike params", () => {
    expect(scrubString("/x?zipcode=123&encode=1")).toBe(
      "/x?zipcode=123&encode=1"
    );
  });
});

describe("scrubString — fragments", () => {
  it("drops the fragment of an absolute URL (recovery access_token)", () => {
    expect(
      scrubString(
        "https://x.app/auth/update-password#access_token=eyJabc&refresh_token=r&type=recovery"
      )
    ).toBe("https://x.app/auth/update-password");
  });

  it("drops the fragment of a path", () => {
    expect(scrubString("/auth/update-password#access_token=abc")).toBe(
      "/auth/update-password"
    );
  });

  it("drops a fragment inside an href attribute", () => {
    expect(scrubString('a:href="/p#access_token=zzz"nth-child="1"')).toBe(
      'a:href="/p"nth-child="1"'
    );
  });

  it("drops a hash-only href", () => {
    expect(scrubString('a:href="#access_token=zzz"')).toBe('a:href=""');
  });

  it("keeps a '#' in ordinary text and emails", () => {
    expect(scrubString("Issue #5")).toBe("Issue #5");
    expect(scrubString("a#b@example.com")).toBe("a#b@example.com");
  });
});

describe("scrubUrl", () => {
  it("applies all URL rules to a whole string", () => {
    expect(scrubUrl(`https://x.app/invite/${TOKEN}?code=1#frag`)).toBe(
      "https://x.app/invite/:token?code="
    );
  });
  it("keeps a bare word with # (not URL-like) when it is not a URL", () => {
    expect(scrubUrl("not a url")).toBe("not a url");
  });
});

describe("scrubEvent", () => {
  const base = (over: Record<string, unknown> = {}) =>
    ({
      uuid: "u",
      event: "$pageview",
      properties: {},
      ...over,
    }) as never;

  it("keeps a trip_id property while still scrubbing token URLs", () => {
    const tripId = "11111111-1111-4111-8111-111111111111";
    const cr = scrubEvent(
      base({
        event: "trip_opened",
        properties: {
          trip_id: tripId,
          $current_url: `https://x.app/shared/${TOKEN}`,
          $pathname: `/invite/${TOKEN}`,
        },
      })
    )!;
    const props = cr.properties as Record<string, unknown>;
    expect(props.trip_id).toBe(tripId);
    expect(props.$current_url).toBe("https://x.app/shared/:token");
    expect(props.$pathname).toBe("/invite/:token");
    expect(JSON.stringify(cr)).not.toContain(TOKEN);
  });

  it.each([
    [
      "trip_progress",
      {
        has_dates: true,
        trip_phase: "before",
        place_count: 12,
        planned_day_count: 3,
        day_count: 5,
        route_count: 2,
        member_count: 2,
      },
    ],
    [
      "place_search_ended",
      {
        outcome: "selected",
        result_count: 5,
        selected_rank: 2,
        query_count: 3,
      },
    ],
    ["share_dialog_opened", { has_share_link: true, role: "owner" }],
    ["invite_link_created", {}],
    ["invite_link_copied", {}],
    ["invite_link_revoked", {}],
    ["member_removed", {}],
    ["share_link_enabled", {}],
    ["share_link_copied", {}],
    ["share_link_disabled", {}],
    ["invite_accepted", {}],
  ])("keeps trip_id on %s and introduces nothing token-like", (event, rest) => {
    const tripId = "11111111-1111-4111-8111-111111111111";
    const cr = scrubEvent(
      base({
        event,
        properties: {
          trip_id: tripId,
          ...rest,
          $current_url: `https://x.app/trips/${tripId}`,
        },
      })
    )!;
    const props = cr.properties as Record<string, unknown>;
    expect(props.trip_id).toBe(tripId);
    // The scrubber leaves every other analytics prop untouched...
    for (const [k, v] of Object.entries(rest)) expect(props[k]).toBe(v);
    // ...and no value we send is a 32+ char token (a UUID is 36 chars with
    // dashes but has no 32-char run of token characters).
    for (const v of Object.values(props)) {
      if (typeof v === "string") expect(v).not.toMatch(/[A-Za-z0-9_-]{37,}/);
    }
    expect(JSON.stringify(cr)).not.toContain(TOKEN);
  });

  it("scrubs every URL-bearing property (design section 0.3)", () => {
    const cr = scrubEvent(
      base({
        properties: {
          $current_url: `https://x.app/shared/${TOKEN}`,
          $pathname: `/shared/${TOKEN}`,
          $initial_current_url: `https://x.app/login?redirect=/invite/${TOKEN}`,
          $referrer: `https://x.app/auth/update-password#access_token=eyJ.a.b`,
          $initial_referrer: `https://x.app/auth/callback?code=abc&next=/invite/${TOKEN}`,
          $elements_chain: `a:href="/shared/${TOKEN}"text="/shared/${TOKEN}"`,
          nested: { deep: [{ u: `/invite/${TOKEN}` }] },
          count: 3,
          flag: true,
          nothing: null,
        },
        $set: { $current_url: `/invite/${TOKEN}`, email: "a@b.co" },
        $set_once: { $initial_current_url: `/shared/${TOKEN}#x` },
      })
    )!;
    const json = JSON.stringify(cr);
    expect(json).not.toContain(TOKEN);
    expect(json).not.toContain("eyJ.a.b");
    expect(json).not.toContain("abc&");
    expect(cr.properties.count).toBe(3);
    expect(cr.properties.flag).toBe(true);
    expect(cr.properties.nothing).toBeNull();
    expect(cr.$set?.email).toBe("a@b.co");
    expect(cr.properties.$current_url).toBe("https://x.app/shared/:token");
  });

  it("returns the event (never drops it) and tolerates missing sections", () => {
    const cr = scrubEvent({
      uuid: "u",
      event: "x",
      properties: undefined,
    } as never);
    expect(cr).not.toBeNull();
  });

  it("returns null input as null", () => {
    expect(scrubEvent(null as never)).toBeNull();
  });

  it("rewrites only meta (type 4) href inside $snapshot", () => {
    const cr = scrubEvent(
      base({
        event: "$snapshot",
        properties: {
          $snapshot_data: [
            {
              type: 4,
              data: { href: `https://x.app/invite/${TOKEN}#a`, width: 1 },
            },
            {
              type: 3,
              data: { href: `/shared/${TOKEN}`, text: `/shared/${TOKEN}` },
            },
          ],
          $current_url: `/shared/${TOKEN}`,
        },
      })
    )!;
    const data = cr.properties.$snapshot_data;
    expect(data[0].data.href).toBe("https://x.app/invite/:token");
    expect(data[0].data.width).toBe(1);
    // Non-meta payload is deliberately not walked.
    expect(data[1].data.href).toBe(`/shared/${TOKEN}`);
    // Other properties are still scrubbed.
    expect(cr.properties.$current_url).toBe("/shared/:token");
  });

  it("handles a single (non-array) snapshot event and string payloads", () => {
    const single = scrubEvent(
      base({
        event: "$snapshot",
        properties: {
          $snapshot_data: { type: 4, data: { href: `/invite/${TOKEN}` } },
        },
      })
    )!;
    expect(single.properties.$snapshot_data.data.href).toBe("/invite/:token");

    const compressed = scrubEvent(
      base({
        event: "$snapshot",
        properties: { $snapshot_data: "H4sIAAAA" },
      })
    )!;
    expect(compressed.properties.$snapshot_data).toBe("H4sIAAAA");
  });

  it("survives cyclic structures", () => {
    const a: Record<string, unknown> = { u: `/shared/${TOKEN}` };
    a.self = a;
    expect(() => scrubEvent(base({ properties: a }))).not.toThrow();
  });

  it("never throws on odd input", () => {
    expect(() =>
      scrubEvent(base({ properties: { f: () => 1, d: new Date(0) } }))
    ).not.toThrow();
  });
});

describe("scrubString — catch-all credential params (L4)", () => {
  it.each(["access_token", "refresh_token", "token_hash", "code", "token"])(
    "redacts %s= anywhere in free text",
    (name) => {
      const out = scrubString(`weird ${name}=SECRETVAL&x=1 end`);
      expect(out).not.toContain("SECRETVAL");
      expect(out).toContain(`${name}=[redacted]`);
    }
  );

  it("does not touch lookalikes", () => {
    expect(scrubString("zipcode=123 encode=1")).toBe("zipcode=123 encode=1");
  });

  it("drops a #access_token fragment inside a non-URL-leading string", () => {
    const out = scrubString(
      "page loaded: update#access_token=eyJabc.def&type=recovery ok"
    );
    expect(out).not.toContain("eyJabc");
    expect(out).not.toContain("recovery");
  });

  it("drops #refresh_token / #token_hash / #code fragments too", () => {
    for (const f of ["refresh_token", "token_hash", "code"]) {
      expect(scrubString(`x #${f}=SECRET y`)).not.toContain("SECRET");
    }
  });
});

describe("redactEmails", () => {
  it("replaces emails with [email]", () => {
    expect(redactEmails("Remove jane.doe+x@Example.co.uk now")).toBe(
      "Remove [email] now"
    );
    expect(redactEmails("a@b.co and c@d.io")).toBe("[email] and [email]");
  });
  it("leaves non-emails alone", () => {
    expect(redactEmails("@handle foo@ bar")).toBe("@handle foo@ bar");
  });
});

describe("scrubEvent — autocapture labels (M1)", () => {
  const base = (over: Record<string, unknown>) =>
    ({ uuid: "u", event: "$autocapture", properties: {}, ...over }) as never;

  it("redacts attr__aria-label and attr__title values in $elements_chain", () => {
    const chain =
      'button.btn:attr__aria-label="Remove jane@x.com"attr__title="Trip: Secret Paris"attr__class="btn"nth-child="1"nth-of-type="1"text="Remove";div:nth-child="2"';
    const cr = scrubEvent(base({ properties: { $elements_chain: chain } }))!;
    const out = cr.properties.$elements_chain as string;
    expect(out).not.toContain("jane@x.com");
    expect(out).not.toContain("Secret Paris");
    expect(out).toContain('attr__aria-label="[redacted]"');
    expect(out).toContain('attr__title="[redacted]"');
    expect(out).toContain('attr__class="btn"');
  });

  it("handles escaped quotes inside label values", () => {
    const chain = 'a:attr__aria-label="Say \\"hi\\" to bob"attr__class="x"';
    const out = scrubEvent(base({ properties: { $elements_chain: chain } }))!
      .properties.$elements_chain as string;
    expect(out).not.toContain("bob");
    expect(out).toContain('attr__class="x"');
  });

  it("redacts attr__aria-label / attr__title on the legacy $elements array", () => {
    const cr = scrubEvent(
      base({
        properties: {
          $elements: [
            {
              tag_name: "button",
              "attr__aria-label": "Remove jane@x.com",
              attr__title: "Private trip",
              attr__class: "btn",
            },
          ],
        },
      })
    )!;
    const el = (cr.properties.$elements as Record<string, string>[])[0];
    expect(el["attr__aria-label"]).toBe("[redacted]");
    expect(el.attr__title).toBe("[redacted]");
    expect(el.attr__class).toBe("btn");
  });

  it("blanks clicked element text ($el_text and text= in the chain)", () => {
    const cr = scrubEvent(
      base({
        properties: {
          $el_text: "Paris 2026 Secret Trip",
          $elements_chain:
            'button.btn:attr__class="btn"nth-child="1"text="Paris 2026 \\"Trip\\""nth-of-type="1";div:text="Other"',
          $elements: [
            { tag_name: "button", text: "Louvre", attr__class: "btn" },
          ],
          other: { text: "kept" },
        },
      })
    )!;
    const p = cr.properties as Record<string, any>;
    expect(p.$el_text).toBe("");
    expect(p.$elements_chain).not.toMatch(/Paris|Trip|Other/);
    expect(p.$elements_chain).toContain('text=""');
    expect(p.$elements_chain).toContain('attr__class="btn"');
    expect(p.$elements[0].text).toBe("");
    expect(p.$elements[0].attr__class).toBe("btn");
    expect(p.other.text).toBe("kept");
  });

  it("replaces emails in all property strings (e.g. element text)", () => {
    const cr = scrubEvent(
      base({
        properties: {
          $el_text: "Signed in as jane@x.com",
          $elements_chain: 'p:text="jane@x.com"',
          nested: { a: ["bob@y.org"] },
        },
      })
    )!;
    expect(JSON.stringify(cr.properties)).not.toMatch(/@/);
  });

  it("keeps the email in the person-profile $set (top-level and properties.$set)", () => {
    const cr = scrubEvent(
      base({
        event: "$identify",
        properties: { $set: { email: "jane@x.com" }, other: "jane@x.com" },
        $set: { email: "jane@x.com", email_domain: "x.com" },
      })
    )!;
    expect(cr.$set?.email).toBe("jane@x.com");
    expect((cr.properties.$set as { email: string }).email).toBe("jane@x.com");
    expect(cr.properties.other).toBe("[email]");
  });
});

describe("scrubEvent — $web_vitals (capture_performance.web_vitals)", () => {
  // Shape from posthog-js 1.458: one `$web_vitals` event with $current_url and,
  // per metric, `$web_vitals_<NAME>_value` and a nested `$web_vitals_<NAME>_event`
  // (web-vitals metric incl. attribution: element selector, resource url,
  // interaction target) whose strings may carry URLs, tokens and text.
  const event = {
    event: "$web_vitals",
    properties: {
      $current_url: "https://shtabtravel.vercel.app/shared/SHARETOKEN123/",
      $pathname: "/shared/SHARETOKEN123",
      $referrer: "https://shtabtravel.vercel.app/invite/INVITETOKEN456#frag",
      $web_vitals_LCP_value: 1234.5,
      $web_vitals_LCP_event: {
        name: "LCP",
        value: 1234.5,
        rating: "good",
        navigationType: "navigate",
        $current_url: "https://shtabtravel.vercel.app/invite/INVITETOKEN456",
        attribution: {
          element: "a[href='/shared/SHARETOKEN123'][title='bob@example.com']",
          url: "https://shtabtravel.vercel.app/shared/SHARETOKEN123/cover.jpg?token=abc",
        },
      },
      $web_vitals_INP_value: 80,
      $web_vitals_INP_event: {
        name: "INP",
        value: 80,
        attribution: {
          interactionTarget: "button[aria-label='Invite alice@example.com']",
        },
      },
    },
  };

  it("scrubs tokens, credential params and emails in every nested field", () => {
    const out = scrubEvent(event as never);
    const json = JSON.stringify(out);
    expect(json).not.toContain("SHARETOKEN123");
    expect(json).not.toContain("INVITETOKEN456");
    expect(json).not.toContain("bob@example.com");
    expect(json).not.toContain("alice@example.com");
    expect(json).not.toContain("token=abc");
    expect(json).not.toContain("#frag");
    const props = out!.properties as Record<string, unknown>;
    expect(props.$current_url).toContain("/shared/:token");
    // numeric measurements survive untouched
    expect(props.$web_vitals_LCP_value).toBe(1234.5);
    expect((props.$web_vitals_LCP_event as { value: number }).value).toBe(
      1234.5
    );
  });
});
