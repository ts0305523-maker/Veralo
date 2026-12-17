document.addEventListener('DOMContentLoaded', async () => {
  if (!PZX.getToken()) return location.replace('login.html');
  async function load() {
    const r = await PZX.api('/api/workspaces');
    const el = document.getElementById('list'); el.replaceChildren();
    const linkSelect=document.getElementById('linkWorkspace');if(linkSelect){linkSelect.replaceChildren(new Option('Choose workspace',''));for(const w of r.workspaces){linkSelect.append(new Option(`${w.name} (${w.country_code})`,w.id));}}
    if (!r.workspaces.length) { el.textContent = 'No workspaces yet.'; return; }
    for (const w of r.workspaces) {
      const card=document.createElement('div'); card.className='card'; card.style.marginBottom='0.6rem';
      const strong=document.createElement('strong'); strong.textContent=w.name;
      card.append(strong,document.createTextNode(` · ${w.country_code} · ${w.document_count} docs`));
      el.append(card);
    }
  }
  document.getElementById('add').addEventListener('click',async()=>{
    try {
      if(!document.getElementById('country').value)throw new Error('Select a country before creating a workspace.');
      await PZX.api('/api/workspaces',{method:'POST',body:JSON.stringify({
        name:document.getElementById('name').value,
        country_code:document.getElementById('country').value
      })});
      document.getElementById('name').value=''; await load();
      PZX.message('msg','Workspace created.');
    } catch(e) { PZX.message('msg',e.message,true); }
  });
  const createLink=document.getElementById('createUploadLink');if(createLink)createLink.onclick=async()=>{try{const workspace_id=document.getElementById('linkWorkspace').value;if(!workspace_id)throw new Error('Choose a workspace.');const body={workspace_id,label:document.getElementById('linkLabel').value,password:document.getElementById('linkPassword').value||null,expires_in_hours:Number(document.getElementById('linkExpiry').value||168)};const r=await PZX.api('/api/p3/client-upload-links',{method:'POST',body:JSON.stringify(body)});document.getElementById('linkResult').textContent=`Share this upload-only link with your client: ${r.url}`;}catch(e){PZX.message('linkResult',e.message,true);}};
  try{const flags=await PZX.api('/api/p3/flags');document.getElementById('clientUploadPanel').hidden=!flags.flags?.CLIENT_UPLOAD_LINKS_ENABLED;}catch{}
  load().catch(e=>{document.getElementById('list').textContent=e.message;});
});
