/** One brand: nothing a person reads still carries the retired name. Identifiers, domains and flag keys are not renamed here. */
import fs from "fs";
import path from "path";

const root = path.resolve(__dirname, "..");
const files = [path.join(root, "i18n/locales/en.json"), path.join(root, "i18n/locales/ar.json"), ...(fs.existsSync(path.join(root, "i18n/modules")) ? fs.readdirSync(path.join(root, "i18n/modules")).map((f) => path.join(root, "i18n/modules", f)) : [])];

it("no translated text uses the retired brand", () => {
  const hits = files.flatMap((f) => fs.readFileSync(f, "utf8").split("\n").filter((l) => new RegExp("(?<![-\\w/.@])Kior" + "ex(?!\\.[a-z])|كيوريكس").test(l)).map((l) => `${path.basename(f)}: ${l.trim().slice(0, 80)}`));
  expect(hits).toEqual([]);
});
