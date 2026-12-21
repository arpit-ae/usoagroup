from playwright.sync_api import sync_playwright
import glob,pathlib,xml.etree.ElementTree as ET
urls=[x.text for x in ET.parse('sitemap.xml').iter() if x.tag.endswith('loc')]
with sync_playwright() as w:
 b=w.chromium.launch()
 for width in [360,1440]:
  p=b.new_page(viewport={'width':width,'height':850})
  p.on('pageerror',lambda e:print('error',e))
  def serve(r):
   f=r.request.url.split('/')[-1]
   if f=='products':r.fulfill(json={'success':True,'products':[{'id':'honey500','name':'Honey','amount':325}]})
   elif f in glob.glob('*'):r.fulfill(path=f)
   else:r.abort()
  p.route('**/*',serve)
  p.add_init_script('window.open=u=>window.sent=u')
  for f in ['index.html','products.html','services.html','contact.html','faq.html','terms.html','privacy-policy.html','refund-policy.html','about.html']:
   p.goto('https://usoagroup.in/'+f)
   assert p.locator('h1').count()==1 and p.locator('link[rel=canonical]').get_attribute('href') in urls
   assert not p.evaluate('document.documentElement.scrollWidth>innerWidth'), (width,f)
   if p.locator('.menu').first.is_visible():
    p.locator('.menu').first.click(timeout=1500)
    assert p.locator('.links').first.is_visible()
    p.keyboard.press('Escape')
   if f=='products.html': p.locator('#honey .product-link',has_text='325').wait_for(timeout=2500)
   if f in ['contact.html','index.html']:
    p.evaluate("""()=>{for(let [id,v] of Object.entries({name:'Demo',mobile:'9000000000',requirement:'Honey',message:'check'}))document.getElementById(id).value=v;document.querySelector('#enquiryForm').requestSubmit()}""")
    assert p.evaluate("window.sent?.includes('wa.me/')")
  print(width,'done')
