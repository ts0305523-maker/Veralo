const cfg = window.PZX_CONFIG || {};
    const c = cfg.CONTACT || {};
    // brand logo is image-based; name remains VERALO in config
    document.getElementById('footerBrand').textContent = cfg.BRAND_NAME || 'VERALO';
    document.getElementById('disclaimer').textContent = cfg.DISCLAIMER || '';

    let any = false;
    if (c.support_email && !c.support_email.startsWith('TODO')) {
      document.getElementById('emailCard').style.display = '';
      const a = document.getElementById('supportEmail');
      a.href = 'mailto:' + c.support_email;
      a.textContent = c.support_email;
      any = true;
    }
    if (c.whatsapp_number) {
      document.getElementById('waCard').style.display = '';
      document.getElementById('waLink').href = 'https://wa.me/' + String(c.whatsapp_number).replace(/\D/g, '');
      any = true;
    }
    if (c.whatsapp_channel_url) {
      document.getElementById('waChannelCard').style.display = '';
      document.getElementById('waChannelLink').href = c.whatsapp_channel_url;
      any = true;
    }
    if (c.fb_page_url) {
      document.getElementById('fbCard').style.display = '';
      document.getElementById('fbLink').href = c.fb_page_url;
      any = true;
    }
    if (!any) document.getElementById('todoNotice').style.display = '';
