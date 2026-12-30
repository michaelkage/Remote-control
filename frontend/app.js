const API = (window.REMOTE_CONFIG?.API_BASE_URL || "").replace(/\/$/, "");
const $ = (id) => document.getElementById(id);
let token = sessionStorage.getItem("remote-control-token") || "";
let toastTimer;

function showToast(message, bad=false) {
  const el=$("toast"); el.textContent=message; el.classList.toggle("bad",bad); el.classList.add("show");
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove("show"),3200);
}
function addActivity(title, detail, bad=false) {
  const host=$("activity"); const empty=host.querySelector(".empty"); if(empty) empty.remove();
  const row=document.createElement("div"); row.className="activity-row";
  const dot=document.createElement("i"); dot.className=bad?"activity-dot bad":"activity-dot";
  const body=document.createElement("span"); const strong=document.createElement("b"); strong.textContent=title;
  const small=document.createElement("small"); small.textContent=detail;
  body.append(strong,small); const time=document.createElement("time"); time.textContent=new Date().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
  row.append(dot,body,time); host.prepend(row);
}
function render() { $("login").classList.toggle("hidden",Boolean(token)); $("dashboard").classList.toggle("hidden",!token); $("logout").classList.toggle("hidden",!token); }
async function api(path, options={}) {
  if(!API || API.includes("REPLACE-WITH")) throw new Error("The API address has not been configured yet.");
  const response=await fetch(API+path,{...options,headers:{...(options.headers||{}),Authorization:"Bearer "+token,"Content-Type":"application/json"}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(data.error==="unauthorized"?"Access token rejected.":data.error||"Request failed ("+response.status+")");
  return data;
}
async function checkStatus() {
  try { await api("/api/status"); $("device-status").textContent="API connected · MacroDroid endpoint configured"; $("status-dot").classList.add("online"); }
  catch(e) { $("device-status").textContent=e.message; $("status-dot").classList.remove("online"); }
}
$("login-form").addEventListener("submit",async e=>{
  e.preventDefault(); token=$("token").value.trim(); $("login-error").textContent="";
  try { await api("/api/status"); sessionStorage.setItem("remote-control-token",token); render(); checkStatus(); }
  catch(err) { token=""; $("login-error").textContent=err.message; }
});
$("logout").addEventListener("click",()=>{token="";sessionStorage.removeItem("remote-control-token");$("token").value="";render();});
$("clear-log").addEventListener("click",()=>{$("activity").innerHTML='<p class="empty">Your commands will appear here.</p>';});
document.querySelectorAll("[data-command]").forEach(button=>button.addEventListener("click",async()=>{
  if(button.disabled)return;
  const command=button.dataset.command; button.disabled=true; button.classList.add("busy");
  try { const result=await api("/api/commands",{method:"POST",body:JSON.stringify({command})}); addActivity(command.replaceAll("_"," "),result.message); showToast("Command delivered to MacroDroid"); }
  catch(e) { addActivity(command.replaceAll("_"," "),e.message,true); showToast(e.message,true); }
  finally { button.disabled=false; button.classList.remove("busy"); }
}));
render(); if(token) checkStatus();
