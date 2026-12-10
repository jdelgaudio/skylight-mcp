import { describe, expect, it } from "vitest";
import { parseHtmlForms } from "../src/api/auth.js";

const consentPage = `
<html><head><title>Authorize</title></head><body>
<form action="/oauth/authorize" accept-charset="UTF-8" method="post">
  <input type="hidden" name="authenticity_token" value="abc&amp;123" autocomplete="off" />
  <input type="hidden" name="client_id" value="skylight-mobile" />
  <input type="hidden" name="state" value="st8" />
  <input type="hidden" name="scope" value="everything" />
  <button type="submit" name="button">Authorize</button>
</form>
<form action="/oauth/authorize" method="post">
  <input type="hidden" name="_method" value="delete" />
  <input type="hidden" name="authenticity_token" value="abc" />
  <button type="submit">Deny</button>
</form>
</body></html>`;

describe("parseHtmlForms", () => {
  it("parses action, method and hidden fields of each form", () => {
    const forms = parseHtmlForms(consentPage);
    expect(forms).toHaveLength(2);
    expect(forms[0]).toMatchObject({
      action: "/oauth/authorize",
      method: "post",
      fields: { authenticity_token: "abc&123", client_id: "skylight-mobile", state: "st8", scope: "everything" },
    });
    expect(forms[1].fields._method).toBe("delete");
  });

  it("skips unchecked checkboxes", () => {
    const [form] = parseHtmlForms(`<form action="/x"><input type="checkbox" name="a" value="1"><input type="checkbox" name="b" value="2" checked></form>`);
    expect(form.fields).toEqual({ b: "2" });
  });
});
