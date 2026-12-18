import { build } from "esbuild";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import postcss from "postcss";
import tailwind from "tailwindcss";

// Only fictional actions are bundled. No application server or credentials.
const fixture = `
  import { simulateWork, sequenceProblems } from "@/lib/payroll/attendanceWorkbenchModel";
  import { getFixtureOverview, scheduleFixturePeople } from "./src/scripts/attendanceTest/managerSchedulePreviewActions";
  const pending=new Map();
  const record={source:"API",id:"fixture",type:"IN",at:"2026-10-13T00:00:00Z",status:"VALID",clockFlag:false};
  export async function loadBiometrics({employeeId,day}) {
    const person=scheduleFixturePeople.find(p=>p.id===employeeId);
    const selected=getFixtureOverview().employees.find(e=>e.employeeId===employeeId).days.find(d=>d.date===day);
    const recorded=selected.punches.length>0;
    return {ok:true,data:{lastWasAbsence:pending.get(employeeId)==="NoAttendance",absenceReason:recorded?"Punch evidence exists.":null,automatic:pending.has(employeeId),status:pending.has(employeeId)?"Approved":null,locked:false,employee:{id:employeeId,name:person.name,days:[{
      day,version:"test",schedule:recorded && location.search.includes("no-shift")?null:{checkInTime:selected.scheduleIn,checkOutTime:selected.scheduleOut},records:recorded?[{...record,employeeId}]:[]
    }]}}};
  }
  export async function previewBiometrics(input) {
    window.reviewed=input;
    const selected=getFixtureOverview().employees.find(e=>e.employeeId===input.employeeId).days.find(d=>d.date===input.day);
    const preview=simulateWork(selected.punches.length?[{...record,employeeId:input.employeeId}]:[],input.changes,input.employeeId);
    const check=sequenceProblems(preview.records,null);
    return {ok:true,data:{...preview,warnings:check.warnings,issues:check.errors}};
  }
  export async function retryBiometricsRefresh() {return {ok:true,data:{updated:true}};}
  export async function submitBiometrics(input) {
    const result=await previewBiometrics(input);
    if(result.data.issues.length)return {ok:false,error:"Changes not saved. "+result.data.issues.join(". ")};
    window.submitted=input; pending.set(input.employeeId,input.changes[0].kind); return {ok:true,data:{updated:input.changes[0].kind==="NoAttendance"}};
  }`;
const bundle=await build({entryPoints:["src/scripts/managerScheduleActionsPreview.tsx"],bundle:true,write:false,
  jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},plugins:[{name:"fixtures",setup(b){
    b.onResolve({filter:/^(@\/app\/actions\/|next\/)/},({path})=>({path,namespace:"fixture"}));
    b.onLoad({filter:/.*/,namespace:"fixture"},({path})=>({resolveDir:process.cwd(),contents:
      path.endsWith("managerBiometrics")?fixture:path.endsWith("scheduleWorkspaceAction")?
        'export * from "./src/scripts/attendanceTest/managerSchedulePreviewActions";export function confirmScheduleDays(){} export function getScheduleDayRepair(){}':
        'export default "a";export const useSearchParams=()=>new URLSearchParams();'}));
  }}]});
const css=await postcss([tailwind("./tailwind.config.ts")]).process(await readFile("src/app/globals.css","utf8"),{from:undefined});
const dir="test-results/manager-biometrics";
await mkdir(dir,{recursive:true});
const html='<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css.css+'</style><div id="root"></div><script>'+bundle.outputFiles[0].text.replaceAll("</script","<\\/script")+'</script>';
await writeFile(dir+"/review.html",html);
const leave=await build({bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
  stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import {createRoot} from "react-dom/client";
    import {ManagerLeaveForm} from "@/app/(manager)/managerLeaves/ManagerLeaveForm";
    import {newLeaveValues} from "@/app/(manager)/managerLeaves/form-state";
    import {scheduleFixturePeople} from "./src/scripts/attendanceTest/managerSchedulePreviewActions";
    const params=new URLSearchParams(location.search);
    const employees=scheduleFixturePeople.map(p=>({...p,firstName:"Sample",lastName:p.name.split(" ")[1]}));
    const selected=employees.find(e=>e.id===params.get("employeeId"));
    const values=newLeaveValues(2026,"2026-12-16",selected?.id,params.get("dtrDate"));
    createRoot(document.getElementById("root")).render(<ManagerLeaveForm employees={employees}
      leaveTypes={[{id:1,code:"VL",name:"Vacation leave"}]} initialState={{values,revision:0}}/>);
  `},plugins:[{name:"fictional-leave",setup(b){
    b.onResolve({filter:/^\.\/actions$/},args=>args.importer.endsWith("ManagerLeaveForm.tsx")?
      {path:"leave-actions",namespace:"fake"}:undefined);
    b.onLoad({filter:/.*/,namespace:"fake"},()=>({resolveDir:process.cwd(),contents:'export * from "./src/scripts/attendanceTest/managerLeavePreviewActions";'}));
  }}]});
const leaveHtml=html.split("<script>")[0]+"<script>"+leave.outputFiles[0].text.replaceAll("</script","<\\/script")+"</script>";
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:375,height:812}});
  page.setDefaultTimeout(5000);
  page.on("pageerror",error=>console.error(error));
  await page.route("**/*",route=>route.fulfill({body:html,contentType:"text/html"}));
  await page.route("**/managerLeaves?*",route=>route.fulfill({body:leaveHtml,contentType:"text/html"}));
  await page.goto("http://fixture.invalid/?case=access-off");
  await page.locator("details[id^=day-] > summary").first().click();
  assert.equal(await page.getByText("Fix biometrics",{exact:true}).count(),0);
  assert.equal(await page.getByText("Mark as absent",{exact:true}).count(),0);
  await page.getByRole("link",{name:"Request leave"}).first().click();
  await page.locator("#leave-form").waitFor();
  assert.equal(new URL(page.url()).hash,"#leave-form");
  assert.equal(await page.locator("#leave-employee").inputValue(),"11111111-1111-4111-8111-111111111111");
  assert.equal(await page.locator("#leave-type").inputValue(),"");
  assert.equal(await page.locator("#leave-date-filed").inputValue(),"2026-12-16");
  for(const id of ["leave-start","leave-end"])assert.equal(await page.locator("#"+id).inputValue(),"2026-10-13");
  await page.screenshot({path:dir+"/leave.png",fullPage:true});
  await page.locator("#leave-type").selectOption("VL");
  await page.locator("#leave-reason").fill("Unsaved example");
  await page.goto("http://fixture.invalid/");
  await page.getByPlaceholder("Name or employee number").fill("Alvarez");
  await page.getByRole("combobox",{name:"Show",exact:true}).selectOption("all");
  const anotherDay=page.locator("details[id^=day-]").filter({has:page.locator('a[href*="dtrDate=2026-10-14"]')}).first();
  await anotherDay.locator("summary").click();
  await anotherDay.getByRole("link",{name:"Request leave"}).click();
  for(const id of ["leave-start","leave-end"])assert.equal(await page.locator("#"+id).inputValue(),"2026-10-14");
  assert.equal(await page.locator("#leave-type").inputValue(),"");
  assert.equal(await page.locator("#leave-reason").inputValue(),"");
  console.log("PASS Request leave opens selected employee and resets defaults on another DTR date");
  await page.goto("http://fixture.invalid/?case=no-shift");
  const click=name=>page.getByRole("button",{name,exact:true}).first().click();
  await page.getByPlaceholder("Name or employee number").fill("Alvarez");
  await page.locator("details[id^=day-] > summary").first().click();
  assert.equal(await page.getByText("View history",{exact:true}).first().evaluate(el=>el.nextElementSibling.textContent),"Fix biometrics");
  const leaveLink=page.getByRole("link",{name:"Request leave"}).first();
  assert.equal(await leaveLink.evaluate(el=>el.previousElementSibling.textContent),"Mark as absent");
  await leaveLink.evaluate(el=>el.scrollIntoView({block:"center"}));
  await page.screenshot({path:dir+"/leave-shortcut.png"});
  await click("Fix biometrics");
  const panel=page.getByRole("dialog");
  await panel.getByText(/Using the selected DTR date/).waitFor();
  await panel.getByLabel(/^Change IN/).selectOption("Time");
  assert.equal(await panel.getByLabel("Actual Philippine date and time",{exact:true}).inputValue(),"2026-10-13T08:00");
  await page.screenshot({path:dir+"/selected-date.png"});
  await panel.getByLabel("Actual Philippine date and time",{exact:true}).fill("2026-10-13T08:05:10");
  await click("Review correction");
  await panel.getByText("Missing OUT",{exact:true}).waitFor();
  await click("Save changes");
  await panel.getByText("Changes not saved. Missing OUT",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.submitted),undefined);
  const save=panel.getByRole("button",{name:"Save changes",exact:true});
  await save.hover();
  assert.equal(await save.isEnabled(),true);
  assert.ok(await save.evaluate(el=>{
    const [r,g,b]=getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number);
    return b>r+50 && b>g+50;
  }),"Save stays blue while hovered");
  await page.screenshot({path:dir+"/missing-out.png"});
  await click("Add missing IN or OUT");
  assert.equal(await panel.getByLabel("Capture date",{exact:true}).inputValue(),"2026-10-13");
  await panel.getByRole("combobox",{name:"Direction"}).selectOption("OUT");
  await panel.getByLabel("Actual Philippine time",{exact:true}).fill("17:05:00");
  await click("Review correction");
  await panel.getByText("Save changes").waitFor();
  await panel.getByText(/IN .*08:05:10 AM/).last().waitFor();
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.screenshot({path:dir+"/review.png"});
  await click("Cancel");
  assert.equal(await page.evaluate(()=>window.submitted),undefined);
  await click("Fix biometrics");
  await panel.getByLabel(/^Change IN/).selectOption("Time");
  await panel.getByLabel("Actual Philippine date and time",{exact:true}).fill("2026-10-13T08:05:10");
  await click("Add missing IN or OUT");
  await panel.getByRole("combobox",{name:"Direction"}).selectOption("OUT");
  await panel.getByLabel("Actual Philippine time",{exact:true}).fill("17:05:00");
  await click("Review correction");
  await click("Save changes");
  await panel.getByText(/Approved automatically/).waitFor();
  await click("Retry DTR refresh");
  await panel.getByText("DTR updated.").waitFor();
  await panel.getByText(/Checking this request/).waitFor({state:"hidden"});
  await page.screenshot({path:dir+"/approved.png"});
  const submitted=await page.evaluate(()=>window.submitted);
  assert.equal(submitted.day,"2026-10-13");
  assert.deepEqual(submitted.changes.map(c=>c.kind),["Time","Manual"]);
  await click("Close");
  await click("Fix biometrics");
  await panel.getByText(/Approved automatically/).waitFor();
  await click("Close");
  assert.equal(await page.getByPlaceholder("Name or employee number").inputValue(),"Alvarez");
  await page.getByPlaceholder("Name or employee number").fill("Bautista");
  await page.getByRole("combobox",{name:"Show",exact:true}).selectOption("all");
  await page.locator("details[id^=day-] > summary").first().click();
  assert.equal(await page.getByText("Fix biometrics",{exact:true}).first().evaluate(el=>el.nextElementSibling.textContent),"Mark as absent");
  assert.equal(await page.getByText("Mark as absent",{exact:true}).first().evaluate(el=>el.nextElementSibling.textContent),"Request leave");
  await click("Mark as absent");
  await panel.getByText("Confirm absence").waitFor();
  await panel.getByText(/09:00:00 to 18:00:00/).waitFor();
  await page.screenshot({path:dir+"/absence.png"});
  await page.setViewportSize({width:1366,height:900});
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await page.screenshot({path:dir+"/desktop.png"});
  await page.setViewportSize({width:375,height:812});
  await click("Cancel");
  assert.equal(await page.evaluate(()=>window.submitted.employeeId),submitted.employeeId);
  await click("Mark as absent");
  await click("Confirm absence");
  await panel.getByText(/Absence - Approved automatically/).waitFor();
  await panel.getByText("DTR updated.").waitFor();
  const absence=await page.evaluate(()=>window.submitted);
  assert.equal(absence.day,"2026-10-13");
  assert.deepEqual(absence.changes.map(c=>c.kind),["NoAttendance"]);
  const admin=await build({bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
    stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
      import {createRoot} from "react-dom/client";
      import {AccessManagementClient} from "@/app/(ntg)/access-management/AccessManagementClient";
      import {RequestCard} from "@/app/(ntg)/home/dtr-requests/request-card";
      const account={accountId:"fixture",firstName:"Sample",lastName:"Manager",employeeNo:"01000",email:"sample@example.invalid",
        groupKeys:["MANAGER"],groupNames:["Manager"],managerDepartmentIds:[1],managerDepartmentNames:["Sample branch"],
        status:"Active",canManageDtrCorrections:sessionStorage.getItem("access")==="on"};
      const request={id:"plan",batchId:"batch",periodId:"period",revision:1,employee:"Sample Alvarez (00991)",
        requester:"Sample Manager",day:"2026-10-13",createdAt:"2026-10-14T00:00:00Z",updatedAt:"2026-10-14T00:00:00Z",
        changes:[{id:"edit",kind:"Manual",type:"OUT",at:"2026-10-13T17:05:00",reason:""}],status:"Pending"};
      createRoot(document.getElementById("root")).render(<main className="space-y-4 p-3">
        <p>Fictional Admin preview. All actions are simulated.</p>
        <RequestCard row={request}/>
        <AccessManagementClient dtrAccessAvailable={!location.search.includes("legacy")} accounts={[account]} departments={[{id:1,code:"S",name:"Sample branch"}]}/>
      </main>);`},
    plugins:[{name:"admin-fixture",setup(b){
      b.onResolve({filter:/^(@\/app\/actions\/|next\/)/},({path})=>({path,namespace:"fake"}));
      b.onLoad({filter:/.*/,namespace:"fake"},()=>({contents:`
        export default "a"; export const useRouter=()=>({refresh:()=>{}});
        export const createAdminAccountAction=()=>{},resetAccountPasswordAction=()=>{},revokeAccountSessionsAction=()=>{},updateAccountStatusAction=()=>{};
        export const updateAccountGroupAction=form=>sessionStorage.setItem("access",form.get("canManageDtrCorrections"));
        export const reviewDtrRequestAction=async()=>({ok:true,data:{digest:"test",before:[],after:[{id:"out",type:"OUT",at:"2026-10-13T09:05:00Z"}],warnings:[],periods:["2026-10-A"]}});
        export const approveWorkBatchAction=async()=>({ok:true}),archiveWorkDraftAction=async()=>({ok:true}),refreshWorkBatchAttendanceAction=async()=>({ok:true,data:{message:"DTR refreshed."}});
      `}));
    }}]});
  const adminHtml=html.split('<script>')[0]+'<script>'+admin.outputFiles[0].text.replaceAll("</script","<\\/script")+'</script>';
  await writeFile(dir+"/admin.html",adminHtml);
  await page.route("http://admin.invalid/**",route=>route.fulfill({body:adminHtml,contentType:"text/html"}));
  await page.goto("http://admin.invalid/");
  await page.locator("#admin-account-group").selectOption("MANAGER");
  const switches=page.getByRole("switch",{name:"Fix Biometrics and Mark as Absent",exact:true});
  assert.equal(await switches.count(),2);
  assert.deepEqual(await switches.evaluateAll(items=>items.map(item=>item.getAttribute("aria-checked"))),["false","false"]);
  await page.locator("#admin-account-group").selectOption("HR_ADMIN");
  const access=page.locator("table fieldset");
  assert.equal(await switches.count(),1);
  await page.goto("http://admin.invalid/?legacy");
  assert.equal(await switches.isDisabled(),true);
  await page.getByText("Unavailable until database migration 0131 is applied.").waitFor();
  await access.screenshot({path:dir+"/access-legacy.png"});
  await page.goto("http://admin.invalid/");
  await switches.click();
  await click("Save");
  await page.waitForFunction(()=>sessionStorage.getItem("access")==="on");
  await page.reload();
  assert.equal(await switches.isChecked(),true);
  await access.screenshot({path:dir+"/access.png"});
  await switches.press("Space");
  await click("Save");
  await page.waitForFunction(()=>sessionStorage.getItem("access")==="off");
  await page.reload();
  assert.equal(await switches.isChecked(),false);
  await access.screenshot({path:dir+"/access-off.png"});
  await click("Review request");
  await page.getByText("Proposed DTR").waitFor();
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:dir+"/queue.png"});
  await click("Approve request");
  await page.getByText("DTR refreshed.").waitFor();
  await page.reload();await click("Reject");await click("Confirm rejection");
  await page.getByText("Rejected",{exact:true}).waitFor();
  console.log("PASS Admin switch visibility, save and reload On and Off, manager controls hidden when off, review, approve and reject");
  console.log("PASS Mark as absent, cancel and confirm automatically");
  console.log("PASS Chromium 375px incomplete Save changes, missing OUT feedback, fictional manager row, time edit, new OUT, preview, automatic approval, refresh retry, search retained");
} finally {await browser.close();}
