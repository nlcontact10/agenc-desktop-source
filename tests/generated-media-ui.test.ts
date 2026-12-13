import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

/** Run on a tester's desktop; Chromium cannot launch in the coding sandbox. */
it("opens generated images in a lightbox and routes safe path links to viewer or Finder", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-generated-media-ui-"));
  await build({
    stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';
      import './src/renderer/styles.css';import{Transcript}from'./src/renderer/src/components/Transcript.tsx';
      const cwd='/workspace';const image=cwd+'/.agenc/imagine/image.jpg';const video=cwd+'/.agenc/imagine/video.mp4';const note=cwd+'/note.txt';
      window.actions=[];window.lookups=0;
      window.agenc={platform:'darwin',clipboardWrite:async()=>{},browserSuspend:async()=>{},
        downloadFile:async()=>null,messageFileAction:async(root,path,action)=>{window.actions.push([root,path,action]);return true},
        resolveMessagePaths:async(_root,candidates)=>{window.lookups++;return Object.fromEntries(candidates.filter(path=>path!== '../outside.jpg'&&path!=='missing.jpg').map(path=>[path,{path:path.endsWith('image.jpg')?image:path.endsWith('video.mp4')?video:note,media:path.endsWith('image.jpg')||path.endsWith('video.mp4')}]))}};
      const tick=String.fromCharCode(96);
      const items=[{kind:'assistant',id:'answer',text:'See '+tick+'.agenc/imagine/image.jpg'+tick+' and '+tick+'note.txt'+tick+'; missing '+tick+'missing.jpg'+tick+' and '+tick+'../outside.jpg'+tick+'.'},{kind:'media',id:'generated',paths:[image,video]}];
      flushSync(()=>createRoot(document.getElementById('root')).render(React.createElement(Transcript,{items,streaming:false,cwd,sessionKey:'media-test',findInChat:true})));
    `, resolveDir: repo, sourcefile: "generated-media-ui.jsx", loader: "jsx" },
    bundle: true, platform: "browser", format: "iife", outfile: join(dir, "renderer.js"), logLevel: "silent",
    loader: { ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "dataurl" },
  });
  await writeFile(join(dir, "index.html"), '<!doctype html><html class="platform-mac theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
  await writeFile(join(dir, "main.cjs"), String.raw`
    const{app,BrowserWindow,protocol}=require('electron');const path=require('node:path');const fs=require('node:fs');
    app.setPath('userData',process.env.MEDIA_UI_PROFILE);
    protocol.registerSchemesAsPrivileged([{scheme:'agenc-media',privileges:{stream:true,supportFetchAPI:true,bypassCSP:true}}]);
    app.whenReady().then(async()=>{
      protocol.handle('agenc-media',request=>{
        if(!request.url.includes('video.mp4')) return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl9qL0AAAAASUVORK5CYII=','base64'),{headers:{'content-type':'image/png'}});
        const bytes=fs.readFileSync(process.env.MEDIA_UI_VIDEO);
        const match=/^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range')||'');
        if(!match) return new Response(bytes,{headers:{'content-type':'video/mp4','accept-ranges':'bytes'}});
        const start=match[1]===''?Math.max(0,bytes.length-Number(match[2])):Number(match[1]);
        const end=match[1]===''||match[2]===''?bytes.length-1:Math.min(Number(match[2]),bytes.length-1);
        return new Response(bytes.subarray(start,end+1),{status:206,headers:{'content-type':'video/mp4','accept-ranges':'bytes','content-range':'bytes '+start+'-'+end+'/'+bytes.length}});
      });
      const win=new BrowserWindow({width:920,height:800,show:false,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true}});
      const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()');
      try{
        await win.loadFile(path.join(process.env.MEDIA_UI_DIR,'index.html'));
        await new Promise(resolve=>setTimeout(resolve,180));
        await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"f",metaKey:true,cancelable:true}));');
        const before=await js('const video=document.querySelector(".msg-media video");return {links:[...document.querySelectorAll(".message-file-link")].map(el=>el.textContent),lookups:window.lookups,images:document.querySelectorAll(".msg-media img").length,videos:document.querySelectorAll(".msg-media video").length,videoBox:video.getBoundingClientRect().height,muted:video.muted,autoplay:video.autoplay,controls:video.controls,preload:video.preload,playsInline:video.playsInline,missing:document.body.textContent.includes("missing.jpg"),outside:document.body.textContent.includes("../outside.jpg")}');
        await js('document.querySelectorAll(".message-file-link")[0].click();document.querySelectorAll(".message-file-link")[1].click();');
        await new Promise(resolve=>setTimeout(resolve,80));
        const links=await js('return {lightbox:!!document.querySelector(".media-lightbox"),actions:window.actions}');
        await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));document.querySelector(".msg-media img").click();');
        await new Promise(resolve=>setTimeout(resolve,80));
        const image=await js('return !!document.querySelector(".media-lightbox")');
        await js('document.querySelector(".media-lightbox .media-file-actions button").click();');
        const reveal=await js('return window.actions');
        await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));');
        await new Promise(resolve=>setTimeout(resolve,80));
        const closed=await js('return !document.querySelector(".media-lightbox") && !!document.querySelector(".scoped-find")');
        await js('const video=document.querySelector(".msg-media video");const box=video.getBoundingClientRect();video.dispatchEvent(new MouseEvent("click",{bubbles:true,clientY:box.top+10}));');
        const videoLightbox=await js('const video=document.querySelector(".media-lightbox video");return {open:!!video,muted:video.muted,controls:video.controls,autoplay:video.autoplay}');
        await js('document.querySelectorAll(".media-lightbox .media-file-actions button")[0].click();document.querySelectorAll(".media-lightbox .media-file-actions button")[1].click();');
        const videoActions=await js('return window.actions');
        await js('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));');
        const videoClosed=await js('return !document.querySelector(".media-lightbox") && !!document.querySelector(".scoped-find")');
        process.stdout.write('MEDIA_UI:'+JSON.stringify({before,links,image,reveal,closed,videoLightbox,videoActions,videoClosed})+'\n');app.quit();
      }catch(error){console.error(error);app.exit(1)}
    });
  `);
  const output = await new Promise<string>((done, fail) => {
    const child = spawn(electron, [join(dir, "main.cjs")], { cwd: repo, env: { ...process.env, MEDIA_UI_DIR: dir, MEDIA_UI_PROFILE: join(dir, "profile"), MEDIA_UI_VIDEO: join(repo, "tests", "fixtures", "generated-media-clip.mp4") }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`Generated media UI timed out: ${stderr}`)); }, 30000);
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.on("error", error => { clearTimeout(timer); fail(error); });
    child.on("close", code => { clearTimeout(timer); code === 0 ? done(stdout) : fail(new Error(`Generated media UI exited ${code}: ${stderr}`)); });
  });
  const line = output.split("\n").find(value => value.startsWith("MEDIA_UI:"));
  expect(line).toBeDefined();
  const result = JSON.parse(line!.slice("MEDIA_UI:".length));
  expect(result.before).toMatchObject({ links: ["image.jpg", "note.txt"], lookups: 1, images: 1, videos: 1, muted: true, autoplay: false, controls: true, preload: "metadata", playsInline: true, missing: true, outside: true });
  expect(result.before.videoBox).toBeGreaterThan(100);
  expect(result.links).toMatchObject({ lightbox: true, actions: [["/workspace", "/workspace/note.txt", "reveal"]] });
  expect(result.image).toBe(true);
  expect(result.reveal).toContainEqual(["/workspace", "/workspace/.agenc/imagine/image.jpg", "reveal"]);
  expect(result.closed).toBe(true);
  expect(result.videoLightbox).toEqual({ open: true, muted: true, controls: true, autoplay: true });
  expect(result.videoActions).toContainEqual(["/workspace", "/workspace/.agenc/imagine/video.mp4", "reveal"]);
  expect(result.videoActions).toContainEqual(["/workspace", "/workspace/.agenc/imagine/video.mp4", "open"]);
  expect(result.videoClosed).toBe(true);
});
