import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { build } from "esbuild";
import { chromium } from "playwright";
import postcss from "postcss";
import tailwind from "tailwindcss";

const bundle=await build({
  bundle:true,write:false,jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'},
  stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
   import {createRoot} from "react-dom/client";
   import {DailyBranchPicker,useDailyBranches} from "@/app/(ntg)/payroll/DailyBranchPicker";
   const root=createRoot(document.getElementById("root"));
   function Demo({run}){
     const model=useDailyBranches("fictional",run);
     return <><div className="flex flex-col gap-3 lg:flex-row lg:items-start"><label className="flex-1 text-sm">Payroll period<select className="mt-1 block min-h-11 w-full border"><option>September 1-15, 2026</option></select></label>
       <DailyBranchPicker model={model} busy={false}/></div><output hidden>{model.ids.join(",")}</output></>
   }
   window.show=posted=>{window.posted=posted;root.render(<Demo run={posted?{id:"one",status:"Posted",branchIds:[1,2],branchLabel:"North, South"}:null}/>);};
   window.show(false);
  `},
  plugins:[{name:"fictional",setup(b){
    b.onResolve({filter:/payrollGroupAction$/},({path})=>({path,namespace:"fixture"}));
    b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:`
     export async function dailyBranchOptionsAction(){return ["North","South","Central"].map((name,i)=>({name,id:i+1,remaining:window.posted&&i<2?0:4,posted:window.posted&&i<2?4:0}));}
    `}));
  }}]
});
const css=await postcss([tailwind("./tailwind.config.ts")]).process(await readFile("src/app/globals.css","utf8"),{from:undefined});
const dir="test-results/daily-branches";
await mkdir(dir,{recursive:true});
const browser=await chromium.launch();
try{
 for(const width of [390,1024]){
  const page=await browser.newPage({viewport:{width,height:760}});
  page.setDefaultTimeout(5000);
  await page.route("**/*",r=>r.fulfill({contentType:"text/html",body:'<meta name="viewport" content="width=device-width"><div style="padding:16px" id="root"></div>'}));
  await page.goto("https://fixture.invalid");
  await page.addStyleTag({content:css.css});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const branch=page.getByRole("button",{name:"Branch",exact:true});
  const chosen=ids=>page.waitForFunction(v=>document.querySelector("output").textContent===v,ids);
  await chosen("1,2,3");
  if(width>=1024)assert.equal((await branch.boundingBox()).y,(await page.locator("select").boundingBox()).y);
  await branch.click();
  await page.getByLabel(/Central/).uncheck();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:dir+"/"+width+".png"});
  await page.getByText("Apply").click();
  await chosen("1,2");
  await branch.click();
  await page.getByText("Clear").click();
  await page.getByPlaceholder("Search branches").fill("South");
  await page.getByLabel(/South/).check();
  await page.getByText("Apply").click();
  await chosen("2");
  await page.evaluate(()=>window.show(true));
  await page.getByText("Process remaining branches").waitFor();
  assert.ok(await branch.isDisabled());
  await page.getByText("Process remaining branches").click();
  await chosen("3");
  await branch.click();
  assert.ok(await page.getByLabel(/North/).isDisabled());
  await page.close();
 }
 console.log("PASS branch picker at 390 and 1024 px: defaults, multi-select, search, single selection, pending branches");
}finally{await browser.close();}
