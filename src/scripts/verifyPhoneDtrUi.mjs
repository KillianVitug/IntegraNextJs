import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { build } from "esbuild";
import { chromium } from "playwright";
import postcss from "postcss";
import tailwind from "tailwindcss";

const bundle = await build({
  bundle: true, write: false, jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
  stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import { createRoot } from "react-dom/client";
    import { DisabledPhoneSync, PhoneDtrSync } from "@/app/(ntg)/payroll/PhoneDtrSync";
    const root=createRoot(document.getElementById("root"));
    window.disabled=()=>root.render(<DisabledPhoneSync reason="Phone attendance is disabled."/>);
    window.reloads=0;
    window.initial=window.next={revision:"a",configured:true,input:"x",access:"editable",pending:true,
      syncedAt:new Date().toISOString(),refreshedAt:new Date().toISOString()};
    window.draw=(editing=false)=>root.render(<PhoneDtrSync key={window.initial.revision}
      periodId="fictional" initial={window.initial} editing={editing} reload={()=>window.reloads++}/>);
    window.draw();
  ` },
  plugins: [{ name: "fictional-actions", setup(b) {
    b.onResolve({filter:/attendanceSourceAction$/}, ({path})=>({path, namespace:"fixture"}));
    b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:`
      export const phoneDtrStatusAction=async()=>window.next;
      export const syncPhoneDtrAction=async()=>window.fail ? {ok:false,error:"Sync failed. Retry."} :
        {ok:true,data:{outcome:"refreshed",status:window.next}};
    `}));
  }}],
});
const css = await postcss([tailwind("./tailwind.config.ts")]).process(await readFile("src/app/globals.css","utf8"),{from:undefined});
const dir = "test-results/phone-dtr";
await mkdir(dir,{recursive:true});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(5000);
  await page.setContent('<meta name="viewport" content="width=device-width"><div id="root" style="padding:12px"></div>');
  await page.addStyleTag({content:css.css});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const button=page.getByRole("button",{name:"Sync Now"});
  await button.waitFor();
  await page.getByText("Totals reflect the last phone sync").waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=390));
  await page.locator("#root").screenshot({path:dir+"/mobile.png"});
  await page.evaluate(()=>window.fail=true);
  await button.click();
  await page.getByText("Sync failed. Retry.").waitFor();
  await page.evaluate(()=>{window.fail=false; window.next={...window.next,revision:"b"};});
  await button.click();
  await page.waitForFunction(()=>window.reloads===1);
  await page.evaluate(()=>{window.initial=window.next; window.draw(true);});
  await page.getByText("Save or discard your edits before syncing.").waitFor();
  assert.ok(await button.isDisabled());
  await page.evaluate(()=>{window.next={...window.next,revision:"c"};document.dispatchEvent(new Event("visibilitychange"));});
  await page.getByText(/Save or discard/).waitFor();
  assert.equal(await page.evaluate(()=>window.reloads),1);
  await page.evaluate(()=>window.draw(false));
  await page.waitForFunction(()=>window.reloads===2);
  await page.evaluate(()=>{window.initial={...window.next,access:"protected"};window.draw();});
  await page.getByText(/Protected period/).waitFor();
  assert.ok(await button.isDisabled());
  await page.evaluate(()=>{window.initial={...window.next,revision:"d",configured:false};window.draw();});
  await page.getByText(/payroll read key/).waitFor();
  assert.ok(await button.isDisabled());
  await page.evaluate(()=>window.disabled());
  await page.getByText("Phone attendance is disabled.").waitFor();
  assert.ok(await button.isVisible() && await button.isDisabled());
  await page.locator("#root").screenshot({path:dir+"/disabled.png"});
  console.log("PASS phone DTR panel: disabled and unconfigured states, mobile fit, sync retry, automatic reload, draft deferral, protected period");
} finally { await browser.close(); }
