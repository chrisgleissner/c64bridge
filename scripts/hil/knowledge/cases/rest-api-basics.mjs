// REST interface rules that hold on every Ultimate product (doc/c64u/c64-rest-api.md, doc/vice/vice-bm-vs-c64u-rest.md,
// data/ultimate/hardware.md): URL form, JSON errors, the Network Password header, /v1/info fields, registered routes
// (checked with an undeclared argument, which the firmware rejects with 400 before the handler runs, so no command runs),
// the routes only the Ultimate 64 family has, and the configuration commands on one category (Printer Settings).
// machine:poweroff is never called. Every configuration change is put back.
import { itemOf } from "../config-item.mjs";
import { ABSENT_ROUTE_WORDS, categoryValues, enc, errorsOf, json, openapiPaths, restoreCategory } from "../rest-api-lib.mjs";

const CATEGORY = "Printer Settings";
const PASSWORD = "kc3-rest-password";
const PW_ITEM = "/v1/configs/Network%20Settings/Network%20Password";

/** Routes the Ultimate 64 family registers and the U2 family answers 404 for (ULT-083). */
const U64_ONLY_ROUTES = ["/v1/machine:debugreg", "/v1/streams/{stream}:start", "/v1/streams/{stream}:stop"];

/** Whether an /v1/info answer has the fields REST-023 lists for the product (core_version on the Ultimate 64 family only). */
export function infoFields(info, target) {
  const base = ["product", "firmware_version", "git_commit_hash", "fpga_version", "hostname", "unique_id", "ethernet_mac", "wifi_mac"];
  const missing = base.filter((k) => !(k in info));
  const core = "core_version" in info;
  return { missing, core, ok: missing.length === 0 && (target === "u2" ? !core : core) };
}

/** The route classes of ULT-083/VICE-011/VICE-012 from the OpenAPI paths: Ultimate 64 only routes present or absent, no register-style route. */
export function routeClasses(paths) {
  return {
    u64Only: U64_ONLY_ROUTES.filter((p) => paths.includes(p)),
    registerLike: paths.filter((p) => ABSENT_ROUTE_WORDS.test(p) && !/debugreg/.test(p)),
  };
}

export default {
  assertions: ["A:REST-003", "A:REST-004", "A:REST-133", "A:REST-005", "A:REST-007", "A:REST-008", "A:REST-009", "A:REST-010", "A:REST-011", "A:REST-012",
    "A:REST-023", "A:REST-024", "A:ULT-083", "A:ULT-084", "A:VICE-011", "A:VICE-012", "A:VICE-013", "A:VICE-021", "A:VICE-022", "A:VICE-024",
    "A:REST-058", "A:REST-059", "A:ULT-092", "A:ULT-182", "A:TOOL-007", "A:TOOL-076", "A:TOOL-077", "A:VICE-014"],
  targets: ["u64", "c64u", "u2"],
  description: "REST rules on every product: URL form, JSON errors, password header, info fields, registered routes, configuration commands on one category",
  timeoutMs: 240_000,
  async run(ctx) {
    const t = ctx.target;
    const get = (p, o) => ctx.rest("GET", p, o);
    const put = (p, o) => ctx.rest("PUT", p, o);
    const bytesOf = (r) => r.bytes?.length ?? 0;

    // ---- REST-003: route:command?arguments and route/path:command
    const mem3 = await get("/v1/machine:readmem?address=0400&length=3");
    const filesInfo = await get("/v1/files/Temp:info");
    const catItem = await get(`/v1/configs/${enc(CATEGORY)}/${enc("Ink density")}`);
    ctx.check("REST-003 route:command?arguments (readmem length=3 returns 3 bytes), route/path:command (files/Temp:info names Temp), route/path/path (configs/category/item)",
      mem3.status === 200 && bytesOf(mem3) === 3 && filesInfo.status === 200 && json(filesInfo).files?.path === "Temp" && catItem.status === 200 && itemOf(catItem.json, CATEGORY, "Ink density") !== null,
      `readmem ${mem3.status}/${bytesOf(mem3)}; files ${filesInfo.status} ${JSON.stringify(json(filesInfo).files)}; item ${catItem.status}`, "REST-003");

    // ---- REST-004, REST-010, REST-011, REST-005
    const version = await get("/v1/version");
    const info = await get("/v1/info");
    const bad = {
      lengthZero: await get("/v1/machine:readmem?address=0400&length=0"),
      bogus: await get("/v1/machine:readmem?address=0400&bogus=1"),
      noAddress: await get("/v1/machine:readmem"),
      noData: await put("/v1/machine:writemem?address=0400"),
      noTracks: await put("/v1/files/Temp/kc-none.dnp:create_dnp"),
    };
    ctx.check("REST-004 every answer, success or error, is JSON with an errors array", [version, info, ...Object.values(bad)].every((r) => /json/.test(r.contentType) && Array.isArray(json(r).errors)),
      [version, info, ...Object.values(bad)].map((r) => `${r.status} ${r.contentType}`).join("; "), "REST-004");
    ctx.check("REST-010 an undeclared argument answers 400 'Function readmem does not have parameter bogus'", bad.bogus.status === 400 && errorsOf(bad.bogus).includes("Function readmem does not have parameter bogus"), `${bad.bogus.status} ${JSON.stringify(errorsOf(bad.bogus))}`, "REST-010");
    ctx.check("REST-011 a missing required argument answers 400 (readmem address, writemem data, create_dnp tracks)", [bad.noAddress, bad.noData, bad.noTracks].every((r) => r.status === 400 && errorsOf(r).some((e) => /requires parameter/.test(e))),
      [bad.noAddress, bad.noData, bad.noTracks].map((r) => `${r.status} ${JSON.stringify(errorsOf(r))}`).join("; "), "REST-011");
    const ok = await get("/v1/machine:readmem?address=0400&length=4");
    const menuClosed = await get("/v1/machine:menu_screen");
    ctx.check("REST-005 readmem success is application/octet-stream; its error and the menu_screen error are JSON with errors", ok.status === 200 && ok.contentType === "application/octet-stream"
      && [bad.lengthZero, menuClosed].every((r) => r.status >= 400 && /json/.test(r.contentType) && errorsOf(r).length > 0), `${ok.status} ${ok.contentType}; length 0 ${bad.lengthZero.status} ${bad.lengthZero.contentType}; menu_screen ${menuClosed.status} ${menuClosed.contentType}`, "REST-005");
    ctx.check("VICE-013 GET /v1/version answers 0.1 and GET /v1/info the product", version.status === 200 && json(version).version === "0.1" && info.status === 200 && typeof json(info).product === "string", `${version.status} ${json(version).version}; ${json(info).product}`, "VICE-013");

    // ---- REST-023, REST-024: /v1/info fields
    const f = infoFields(json(info), t);
    ctx.observe("infoKeys", Object.keys(json(info)));
    ctx.check("REST-023 /v1/info carries product, firmware_version, git_commit_hash, fpga_version, hostname, unique_id, ethernet_mac and wifi_mac, and core_version on the Ultimate 64 family only", f.ok, `missing ${f.missing.join(",") || "none"}; core_version ${f.core}`, "REST-023");
    if (t === "u2") ctx.notApplicable("REST-133", "the U2+L reports no core_version");
    else ctx.check("REST-133 core_version is formatted 1.%02x and fpga_version 1%02x (1.50 and 126 here)", /^1\.[0-9a-f]{2}$/.test(json(info).core_version ?? "") && /^1[0-9a-f]{2}$/.test(json(info).fpga_version ?? ""), `${json(info).core_version} ${json(info).fpga_version}`, "REST-133");
    if (json(info).firmware_version === "3.15a") {
      ctx.check("REST-024 git_commit_hash, ethernet_mac and wifi_mac are present in a firmware that reports 3.15a", ["git_commit_hash", "ethernet_mac", "wifi_mac"].every((k) => json(info)[k]),
        `${json(info).firmware_version} ${json(info).git_commit_hash} ${json(info).ethernet_mac} ${json(info).wifi_mac}`, "REST-024");
    } else ctx.notApplicable("REST-024", "firmware does not report 3.15a");

    // ---- routes: the device's own OpenAPI document, undeclared-argument probes, the Ultimate 64 family only routes
    const oa = await get("/openapi.yaml", { timeoutMs: 30000 });
    const paths = openapiPaths(oa.text);
    const cls = routeClasses(paths);
    ctx.observe("openapiPaths", paths.length);
    ctx.observe("u64OnlyRoutes", cls.u64Only);
    const routes = [
      ["PUT", "/v1/machine:reset"], ["PUT", "/v1/machine:reboot"], ["PUT", "/v1/machine:pause"], ["PUT", "/v1/machine:resume"], ["PUT", "/v1/machine:menu_button"],
      ["GET", "/v1/machine:menu_screen"], ["GET", "/v1/machine:readmem?address=0400"], ["PUT", "/v1/machine:writemem?address=0400&data=00"], ["GET", "/v1/machine:heap"],
      ["PUT", "/v1/runners:sidplay?file=x"], ["PUT", "/v1/runners:modplay?file=x"], ["PUT", "/v1/runners:load_prg?file=x"], ["PUT", "/v1/runners:run_prg?file=x"], ["PUT", "/v1/runners:run_crt?file=x"],
      ["GET", "/v1/drives"], ["PUT", "/v1/drives/a:reset"], ["GET", "/v1/configs"], ["PUT", "/v1/configs:load_from_flash"],
      ["GET", "/v1/files/Temp:info"], ["PUT", "/v1/files/Temp/kc-none.d64:create_d64"], ["PUT", "/v1/files/Temp/kc-none.d71:create_d71"], ["PUT", "/v1/files/Temp/kc-none.d81:create_d81"], ["PUT", "/v1/files/Temp/kc-none.dnp:create_dnp?tracks=1"],
      ["GET", "/v1/help"], ["GET", "/v1/version"], ["GET", "/v1/info"],
    ];
    const probed = [];
    for (const [m, p] of routes) {
      const base = p.replace(/\?.*/, "");
      const q = p.includes("?") ? p.slice(p.indexOf("?")) : "";
      const r = await ctx.rest(m, `${base}${q}${q ? "&" : "?"}kcbogus=1`);
      probed.push({ route: `${m} ${base}`, status: r.status, text: errorsOf(r)[0] });
    }
    const notFound = probed.filter((x) => !(x.status === 400 && /does not have parameter kcbogus/.test(x.text ?? "")));
    ctx.observe("routeProbes", probed.map((x) => `${x.route} ${x.status}`));
    ctx.check("ULT-084 every route of the all-products list is registered: an undeclared argument is rejected with 400 before the handler runs", notFound.length === 0, notFound.map((x) => x.route).join(", ") || "all registered", "ULT-084");
    ctx.check("ULT-084 the device's OpenAPI document lists the route set", ["/v1/machine:reset", "/v1/machine:reboot", "/v1/machine:readmem", "/v1/machine:writemem", "/v1/runners:run_prg", "/v1/drives", "/v1/configs", "/v1/files/{path}:info", "/v1/files/{path}:create_d64", "/v1/files/{path}:create_dnp", "/v1/help", "/v1/version", "/v1/info"].every((p) => paths.includes(p)), `${oa.status} ${paths.length} paths`, "ULT-084");
    const mi = await get("/v1/machine:input");
    const dbg = await get("/v1/machine:debugreg");
    const streamStop = await put("/v1/streams/video:stop");
    const measure = await get("/v1/machine:measure");
    if (t === "u2") {
      ctx.check("ULT-083 U2 family: machine:input answers 501, machine:debugreg and the streams routes 404 (poweroff not called)", mi.status === 501 && dbg.status === 404 && streamStop.status === 404 && cls.u64Only.length === 0,
        `input ${mi.status} ${JSON.stringify(errorsOf(mi))}; debugreg ${dbg.status}; streams ${streamStop.status}; u64-only paths in OpenAPI ${cls.u64Only.join(",") || "none"}`, "ULT-083");
      ctx.check("TOOL-007 a U2+L answers machine:input 501, has no machine:debugreg and no stream routes (poweroff not called)", mi.status === 501 && dbg.status === 404 && streamStop.status === 404, `${mi.status}/${dbg.status}/${streamStop.status}`, "TOOL-007");
      ctx.check("REST-012 on the U2+L machine:input and machine:measure answer 501 (poweroff not called; modplay answers 404 for a missing file, so the U2+L has a sampler)", mi.status === 501 && measure.status === 501, `input ${mi.status}; measure ${measure.status}`, "REST-012");
      ctx.check("TOOL-076 machine:input answers 501 on the U2+L", mi.status === 501, `${mi.status}`, "TOOL-076");
      ctx.check("VICE-014 cartridges answer machine:input with 501", mi.status === 501, `${mi.status}`, "VICE-014");
    } else {
      ctx.check("ULT-083 Ultimate 64 family: machine:input and machine:debugreg answer 200, stream routes are registered", mi.status === 200 && dbg.status === 200 && streamStop.status === 200 && cls.u64Only.length === 3,
        `input ${mi.status}; debugreg ${dbg.status}; streams:stop ${streamStop.status}; OpenAPI ${cls.u64Only.join(",")}`, "ULT-083");
      ctx.notApplicable("TOOL-007", "TOOL-007 states the cartridge firmware only");
      ctx.check("REST-012 machine:measure answers 501 where the FPGA build lacks the bus-measure unit (this device)", measure.status === 501, `${measure.status}`, "REST-012");
      ctx.check("TOOL-076 machine:input is registered and answers 200 on this device", mi.status === 200 && Array.isArray(json(mi).joysticks), `${mi.status}`, "TOOL-076");
      ctx.check("VICE-014 GET machine:input reads the held input (keyboard, joysticks, mouse)", mi.status === 200 && "keyboard" in json(mi) && "mouse" in json(mi), `${mi.status} ${Object.keys(json(mi)).join(",")}`, "VICE-014");
    }
    ctx.check("VICE-011 REST has no register route: the OpenAPI document has no register, bank, checkpoint, step, snapshot, palette or userport path; only machine:debugreg on the Ultimate 64 family", cls.registerLike.length === 0 && (t === "u2" ? !paths.includes("/v1/machine:debugreg") : paths.includes("/v1/machine:debugreg")), `${cls.registerLike.join(",") || "none"}; debugreg listed ${paths.includes("/v1/machine:debugreg")}`, "VICE-011");
    ctx.check("VICE-012 REST has no register update route (same OpenAPI check)", cls.registerLike.length === 0 && !paths.some((p) => /machine:(set|write)?reg/i.test(p) && !/debugreg/.test(p)), cls.registerLike.join(",") || "none", "VICE-012");

    // ---- menu_screen while a menu is open (TOOL-077)
    let menuOpen;
    try {
      await put("/v1/machine:menu_button");
      await ctx.sleep(1500);
      menuOpen = await get("/v1/machine:menu_screen");
    } finally {
      for (let i = 0; i < 2; i++) {
        const s = await get("/v1/machine:menu_screen");
        if (s.status !== 200) break;
        await put("/v1/machine:menu_button");
        await ctx.sleep(1000);
      }
    }
    const closed = await get("/v1/machine:menu_screen");
    ctx.check("TOOL-077 machine:menu_screen answers 200 with 2000 bytes while the menu is open and 404 after it is closed", menuOpen?.status === 200 && menuOpen.contentType === "application/octet-stream" && bytesOf(menuOpen) === 2000, `${menuOpen?.status} ${menuOpen?.contentType} ${bytesOf(menuOpen ?? {})}`, "TOOL-077");
    ctx.check("no menu left open (cleanup)", closed.status === 404, `menu_screen ${closed.status}`);

    // ---- configuration commands on one category
    const before = await categoryValues(ctx, CATEGORY);
    ctx.check("Printer Settings readable (precondition)", before && "Ink density" in before && "Page top margin (default is 5)" in before, JSON.stringify(Object.keys(before ?? {})));
    const inkItem = itemOf((await get(`/v1/configs/${enc(CATEGORY)}/${enc("Ink density")}`)).json, CATEGORY, "Ink density");
    const choices = (inkItem?.values ?? []).filter((v) => v !== before["Ink density"]);
    const [v1, v2] = choices;
    try {
      // ULT-092: GET and PUT accept * and ? in category and item without regard to case; PUT changes the first match.
      const marginName = "Page top margin (default is 5)";
      const marginItem = itemOf((await get(`/v1/configs/${enc(CATEGORY)}/${enc(marginName)}`)).json, CATEGORY, marginName);
      const heightName = "Page height (default is 60)";
      const heightBefore = before[heightName];
      const marginBefore = before[marginName];
      const wild = await get(`/v1/configs/${enc("printer*")}/${enc("PAGE*")}`);
      const wildNames = Object.keys(json(wild)[CATEGORY] ?? {});
      const marginTo = marginItem.min !== undefined && Number(marginBefore) + 1 <= marginItem.max ? Number(marginBefore) + 1 : Number(marginBefore) - 1;
      await ctx.configSet(CATEGORY, marginName, marginBefore);
      await ctx.configSet(CATEGORY, heightName, heightBefore);
      const first = await put(`/v1/configs/${enc("PRINTER*")}/${enc("page*")}?value=${marginTo}`);
      const after = await categoryValues(ctx, CATEGORY);
      ctx.check("ULT-092 GET and PUT accept * and ? in category and item without regard to case; PUT changes the first match only (the first Page item changed, the second did not)",
        wild.status === 200 && wildNames.length === 2 && first.status === 200 && String(after[marginName]) === String(marginTo) && String(after[heightName]) === String(heightBefore),
        `GET ${wild.status} ${wildNames.join("|")}; PUT ${first.status} ${JSON.stringify(errorsOf(first))}; ${marginName} ${marginBefore} -> ${after?.[marginName]}; ${heightName} ${after?.[heightName]}`, "ULT-092");
      const unkCat = await put("/v1/configs/NoSuchCategory/Foo?value=1");
      const unkItem = await put(`/v1/configs/${enc(CATEGORY)}/NoSuchItem?value=1`);
      const afterUnknown = await categoryValues(ctx, CATEGORY);
      ctx.check("ULT-182 a PUT to an unknown category or item answers 404 with the documented texts and changes nothing", unkCat.status === 404 && errorsOf(unkCat).includes("There is no config category that matches 'NoSuchCategory'")
        && unkItem.status === 404 && errorsOf(unkItem).includes(`Item 'NoSuchItem' not found in this configuration category [${CATEGORY}].`) && JSON.stringify(afterUnknown) === JSON.stringify(after),
        `${unkCat.status} ${JSON.stringify(errorsOf(unkCat))}; ${unkItem.status} ${JSON.stringify(errorsOf(unkItem))}`, "ULT-182");
      ctx.check("VICE-021 GET /v1/configs lists the categories, /{category} the items and /{category}/{item} one item", (json(await get("/v1/configs")).categories ?? []).includes(CATEGORY) && Object.keys(after).length > 3 && itemOf(catItem.json, CATEGORY, "Ink density") !== null, `${Object.keys(after).length} items`, "VICE-021");

      // VICE-022: POST /v1/configs with nested JSON, exact names
      await ctx.configSet(CATEGORY, "Ink density", before["Ink density"]);
      const post = await ctx.rest("POST", "/v1/configs", { body: JSON.stringify({ [CATEGORY]: { "Ink density": v1 } }), headers: { "Content-Type": "application/json" } });
      const afterPost = await categoryValues(ctx, CATEGORY);
      ctx.check("VICE-022 POST /v1/configs with nested JSON sets the named item", post.status === 200 && afterPost["Ink density"] === v1, `${post.status} ${JSON.stringify(errorsOf(post))}; Ink density ${afterPost?.["Ink density"]} (wanted ${v1})`, "VICE-022");

      // REST-058: the change takes effect at once and is not in flash: load_from_flash of the category returns the flash value
      ctx.check("REST-058 a PUT or POST change takes effect at once (read back)", afterPost["Ink density"] === v1 && String(after[marginName]) === String(marginTo), `${afterPost?.["Ink density"]}`, "REST-058");
      const deep = await put(`/v1/configs/${enc(CATEGORY)}/${enc("Ink density")}:load_from_flash`);
      const deepReset = await put(`/v1/configs/${enc(CATEGORY)}/${enc("Ink density")}:reset_to_default`);
      ctx.check("REST-059 a configs: command with a path deeper than a category answers 400 'Path depth exceeds 1.' (load_from_flash, reset_to_default; save_to_flash not called)", [deep, deepReset].every((r) => r.status === 400 && errorsOf(r).includes("Path depth exceeds 1.")), `${deep.status} ${JSON.stringify(errorsOf(deep))}; ${deepReset.status} ${JSON.stringify(errorsOf(deepReset))}`, "REST-059");
      const load = await put(`/v1/configs/${enc(CATEGORY)}:load_from_flash`);
      const afterLoad = await categoryValues(ctx, CATEGORY);
      ctx.observe("loadFromFlash", { status: load.status, inkBefore: before["Ink density"], inkAfter: afterLoad?.["Ink density"], marginAfter: afterLoad?.[marginName] });
      ctx.check("REST-058 the changes live in memory only: load_from_flash of the category returns the values that were in flash (not the changed ones)", load.status === 200 && afterLoad["Ink density"] !== v1 && String(afterLoad[marginName]) !== String(marginTo),
        `load ${load.status}; Ink density ${afterLoad?.["Ink density"]} (changed to ${v1}); margin ${afterLoad?.[marginName]} (changed to ${marginTo})`, "REST-058");
      ctx.check("REST-059 load_from_flash accepts one category and answers 200", load.status === 200, `${load.status}`, "REST-059");

      // VICE-024: reset_to_default of the category: every item shows its default
      await put(`/v1/configs/${enc(CATEGORY)}/${enc("Ink density")}?value=${enc(v2 ?? v1)}`);
      const reset = await put(`/v1/configs/${enc(CATEGORY)}:reset_to_default`);
      const full = await get(`/v1/configs/${enc(CATEGORY)}/${enc("*")}`);
      const items = json(full)[CATEGORY] ?? {};
      const notDefault = Object.entries(items).filter(([, o]) => o && typeof o === "object" && o.default !== undefined && String(o.current) !== String(o.default)).map(([k]) => k);
      ctx.check("VICE-024 PUT configs/{category}:reset_to_default sets every item of the category to its default (category scope; the whole-configuration call is not run)", reset.status === 200 && notDefault.length === 0 && Object.keys(items).length > 3, `${reset.status}; not default: ${notDefault.join(", ") || "none"}`, "VICE-024");
    } finally {
      const failed = await restoreCategory(ctx, CATEGORY, before);
      const final = await categoryValues(ctx, CATEGORY);
      ctx.check("Printer Settings restored (cleanup)", failed.length === 0 && JSON.stringify(final) === JSON.stringify(before), `${failed.join("; ")} ${JSON.stringify(final)}`);
    }

    // ---- REST-009, REST-007, REST-008: the Network Password header
    const open = await get("/v1/version", { headers: { "X-Password": "not-set" } });
    ctx.check("REST-009 on a unit without a password a request with an X-Password header is answered as without it", open.status === 200 && json(open).version === "0.1", `${open.status}`, "REST-009");
    const pwBefore = json(await get(PW_ITEM))["Network Settings"]?.["Network Password"]?.current;
    ctx.check("no Network Password set before the check (precondition)", pwBefore === "", JSON.stringify(pwBefore));
    if (pwBefore === "") {
      let none, wrong, right, nonePut;
      try {
        await put(`${PW_ITEM}?value=${PASSWORD}`);
        none = await get("/v1/version");
        wrong = await get("/v1/version", { headers: { "X-Password": "wrong" } });
        right = await get("/v1/version", { headers: { "X-Password": PASSWORD } });
        nonePut = await put("/v1/machine:resume");
      } finally {
        await ctx.rest("PUT", `${PW_ITEM}?value=`, { headers: { "X-Password": PASSWORD } });
      }
      const pwAfter = json(await get(PW_ITEM))["Network Settings"]?.["Network Password"]?.current;
      ctx.check("Network Password empty again (cleanup)", pwAfter === "", JSON.stringify(pwAfter));
      ctx.check("REST-007 with the password set, the right X-Password header is accepted", right?.status === 200 && json(right).version === "0.1", `${right?.status}`, "REST-007");
      ctx.check("REST-008 a missing or incorrect X-Password header answers 403 (GET without, GET with a wrong one, PUT without)", [none, wrong, nonePut].every((r) => r?.status === 403 && errorsOf(r).includes("Forbidden.")), [none, wrong, nonePut].map((r) => `${r?.status} ${JSON.stringify(errorsOf(r))}`).join("; "), "REST-008");
    }
  },
};
