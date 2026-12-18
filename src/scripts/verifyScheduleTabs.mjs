import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { chromium } from "playwright";
import postcss from "postcss";
import tailwind from "tailwindcss";

// Actual editor and panels, with an isolated, read-only fictional data source.
const fixture = `
import { emptySchedule } from "@/lib/scheduling/model";
const periods=[
  {id:"first",code:"DEC-A",startDate:"2026-12-01",endDate:"2026-12-15",status:"Open"},
  {id:"second",code:"DEC-B",startDate:"2026-12-16",endDate:"2026-12-31",status:"Open"}
];
export function getScheduleWorkspace({departmentId=1,periodId="first",effectiveDate="2026-12-01"}={}) {
  const day=periods.find(p=>p.id===periodId).startDate;
  const snapshot=emptySchedule("rest");
  const employee={id:"one",name:"Sample Alvarez",employeeNo:"001",weeklyDays:[],weeklyHistory:[]};
  const cell={employeeId:"one",day,value:"rest",label:"Rest day",source:"LEGACY",
    defaultValue:"rest",baselineValue:"rest",snapshot,defaultSnapshot:snapshot,baselineSnapshot:snapshot};
  return {departmentId,periodId,effectiveDate,periods,departments:[{id:1,name:"Sample branch"},{id:2,name:"Second branch"}],
    employees:[employee],shifts:[],history:[],warnings:[],cells:[cell],dates:[day],draft:location.search.includes("saved-draft")?{cells:[cell],revision:3,updatedAt:"2026-12-01T00:00:00Z"}:null};
}
function unexpected(){throw Error("Unexpected mutation");}
export { unexpected as archiveWeeklyDefault, unexpected as confirmScheduleDraft, unexpected as deleteScheduleDraft,
  unexpected as getScheduleRequestReceipt, unexpected as saveScheduleDraft, unexpected as saveWeeklyDefaults,
  unexpected as getWeeklyDefaultsPreview };
`;
const bundle=await build({bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
  stdin:{loader:"tsx",resolveDir:process.cwd(),contents:`
    import {createRoot} from "react-dom/client";
    import {ScheduleWorkspaceEditor} from "@/app/schedules/schedule-workspace";
    import {getScheduleWorkspace} from "@/app/actions/scheduleWorkspaceAction";
    createRoot(document.getElementById("root")).render(<ScheduleWorkspaceEditor
      managerView={!location.search.includes("admin")} initialWorkspace={getScheduleWorkspace()} initialView="period"/>);
  `},plugins:[{name:"fixtures",setup(b){
    b.onResolve({filter:/^(@\/app\/actions\/|next\/)/},({path})=>({path,namespace:"fixture"}));
    b.onLoad({filter:/.*/,namespace:"fixture"},({path})=>({resolveDir:process.cwd(),contents:
      path.startsWith("next/")?'export default "a";export const useRouter=()=>({});':fixture}));
  }}]});
const css=await postcss([tailwind("./tailwind.config.ts")]).process(await readFile("src/app/globals.css","utf8"),{from:undefined});
const html='<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><style>'+css.css+
  '</style><main class="p-3" id="root"></main><script>'+bundle.outputFiles[0].text.replaceAll("</script","<\\/script")+'</script>';
const dir="test-results/schedule-tabs";
await mkdir(dir,{recursive:true});
await writeFile(dir+"/preview.html",html);
const browser=await chromium.launch();
try {
  const page=await browser.newPage();
  page.setDefaultTimeout(4000);
  page.on("pageerror",error=>console.error(error));
  await page.route("**/*",r=>r.fulfill({body:html,contentType:"text/html"}));
  const button=name=>page.getByRole("button",{name,exact:true});
  const field=name=>page.locator("label").filter({has:page.getByText(name,{exact:true})}).locator("select,input");
  const tab=name=>page.getByRole("tab",{name});
  const query=key=>new URL(page.url()).searchParams.get(key);
  for(const width of [375,1280]){
    await page.setViewportSize({width,height:850});
    await page.goto("http://fixture.invalid/schedules");
    await button("Open period").waitFor();
    assert.equal(await field("View defaults as of").isVisible(),false);
    assert.equal(await button("Open schedule").count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:dir+"/period-"+width+".png"});
    await field("Payroll period").selectOption("second");
    assert.equal(await button("Apply weekly defaults").isDisabled(),true);
    await tab("Period schedule").press("Home");
    await button("View defaults").waitFor();
    assert.equal(await field("Payroll period").isVisible(),false);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:dir+"/weekly-"+width+".png"});
    await field("View defaults as of").fill("2026-12-10");
    await field("Branch").selectOption("2");
    assert.equal(query("departmentId"),"1");
    await button("View defaults").click();
    assert.equal(query("periodId"),"first");
    assert.equal(query("departmentId"),"2");
    assert.equal(await field("Effective from").inputValue(),"2026-12-10");
    await field("View defaults as of").fill("2026-12-11");
    await tab("Period schedule").click();
    await field("Payroll period").selectOption("second");
    await button("Open period").click();
    assert.equal(query("effectiveDate"),"2026-12-10");
    assert.equal(query("periodId"),"second");
    assert.equal(await button("Cancel").count(),0);
    const cell=page.locator("#period-panel tbody select").first();
    await cell.selectOption("unconfigured");
    await button("Cancel").waitFor();
    assert.equal(await button("Confirm schedule").evaluate(el=>el.nextElementSibling.textContent.trim()),"Cancel");
    assert.equal((await button("Cancel").boundingBox()).y,(await button("Confirm schedule").boundingBox()).y);
    await page.screenshot({path:dir+"/cancel-"+width+".png"});
    await button("Cancel").click();
    assert.equal(await cell.inputValue(),"saved");
    assert.equal(await button("Cancel").count(),0);
    assert.equal(await button("Confirm schedule").isDisabled(),true);
    assert.equal(await field("Branch").isEnabled(),true);
    await button("Apply weekly defaults").click();
    await tab("Weekly defaults").click();
    await field("Effective from").fill("2026-12-12");
    await tab("Period schedule").click();
    await button("Cancel").click();
    await tab("Weekly defaults").click();
    assert.equal(await field("Effective from").inputValue(),"2026-12-12");
    await button("Discard local edits").click();
    await tab("Period schedule").click();
    await button("Apply weekly defaults").click();
    await tab("Weekly defaults").click();
    assert.equal(await field("Branch").isDisabled(),true);
    assert.equal(await button("View defaults").isDisabled(),true);
    await button("Discard local edits").click();
    assert.equal(await field("Branch").isEnabled(),true);
  }
  await page.goto("http://fixture.invalid/schedules?saved-draft");
  const savedCell=page.locator("#period-panel tbody select").first();
  await savedCell.selectOption("unconfigured");
  await button("Cancel").click();
  assert.equal(await savedCell.inputValue(),"saved");
  assert.equal(await button("Confirm schedule").isEnabled(),true);
  assert.equal(await button("Cancel").count(),0);
  assert.ok(await page.getByText(/Saved draft .*revision 3/).isVisible());
  await page.goto("http://fixture.invalid/schedules?admin");
  await button("Open schedule").waitFor();
  assert.ok(await field("Payroll period").isVisible() && await field("View defaults as of").isVisible());
  await button("Apply weekly defaults").click();
  assert.equal(await button("Cancel").count(),0);
  console.log("PASS manager Cancel restores period cells and preserves weekly edits");
  console.log("PASS manager schedule filters at 375 and 1280, tab keyboard, pending selections, unsaved edits and Admin toolbar");
} finally {await browser.close();}
