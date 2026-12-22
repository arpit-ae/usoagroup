import {readFileSync,writeFileSync} from 'node:fs'
writeFileSync('page.mjs','export default '+JSON.stringify(readFileSync('page.html','utf8')))
