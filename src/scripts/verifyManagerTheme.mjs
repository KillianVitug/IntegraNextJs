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
    import { ThemeProvider } from "@/components/theme-provider";
    import ManagerLayout from "@/app/(manager)/layout";
    ManagerLayout({children:<h1>Manager dashboard</h1>}).then(layout=>
      createRoot(document.getElementById("root")).render(
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          {layout}
        </ThemeProvider>));
  ` },
  plugins: [{ name: "fictional-manager", setup(b) {
    b.onResolve({filter:/^(next\/|@\/lib\/auth\/server|@\/app\/actions\/authAction)/},
      ({path})=>({path, namespace:"fixture"}));
    b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:`
      export default "a";
      export const usePathname=()=>"/managerHome", connection=()=>{},
        requireManager=()=>({employeeFirstName:"Sample",employeeLastName:"Manager"}),
        logoutAction=()=>{window.loggedOut=true};
    `}));
  }}],
});
const css = await postcss([tailwind("./tailwind.config.ts")]).process(await readFile("src/app/globals.css","utf8"),{from:undefined});
const html = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css.css+
  '</style><div id="root"></div><script>'+bundle.outputFiles[0].text.replaceAll("</script","<\\/script")+'</script>';
const dir="test-results/manager-theme";
await mkdir(dir,{recursive:true});
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1050,height:720},colorScheme:"light"});
  page.setDefaultTimeout(5000);
  page.on("pageerror",error=>console.error(error));
  await page.route("**/*",route=>route.fulfill({body:html,contentType:"text/html"}));
  await page.goto("http://fixture.invalid/managerHome");
  const trigger=page.getByRole("button",{name:"Toggle theme"});
  const choose=async name=>{
    await trigger.click();
    await page.getByRole("menuitem",{name,exact:true}).click();
    assert.equal(await page.evaluate(()=>window.loggedOut),undefined);
  };
  await trigger.waitFor();
  assert.ok(await trigger.evaluate(el=>el.nextElementSibling.querySelector("button[type=submit]")?.textContent==="Logout"));
  await choose("Dark");
  await page.locator("html.dark").waitFor();
  await page.reload();
  await page.locator("html.dark").waitFor();
  await trigger.click();
  await page.getByRole("menuitem",{name:"Light"}).waitFor();
  await page.locator("aside").screenshot({path:dir+"/sidebar.png",animations:"disabled"});
  await page.keyboard.press("Escape");
  await page.locator("label[for=app-sidebar-toggle]").click();
  await choose("Light");
  await page.locator("html.light").waitFor();
  await page.setViewportSize({width:375,height:812});
  await choose("System");
  await page.emulateMedia({colorScheme:"dark"});
  await page.locator("html.dark").waitFor();
  await trigger.click();
  await page.getByRole("menuitem",{name:"System"}).waitFor();
  await page.screenshot({path:dir+"/mobile.png",animations:"disabled"});
  console.log("PASS manager theme above Logout, dark reload, collapsed light, mobile system change");
} finally { await browser.close(); }
