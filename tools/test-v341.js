const fs=require('fs'),assert=require('assert');
const m=require('../js/v332.js');
assert.strictEqual(m.VERSION,'3.42');
const js=fs.readFileSync(__dirname+'/../js/v332.js','utf8');
// 不再传 null 哈希给原生端（旧版安卓把 JSON null 读成 "null" 当哈希）
assert(!/modelDownload\(JSON\.stringify\(\{[^}]*sha256: m\.sha256 \|\| null/.test(js),'native payload must not send null sha');
assert(js.includes('repo: f.repo')&&js.includes('path: f.path'),'native payload carries repo/path for official hash lookup');
const java=fs.readFileSync(__dirname+'/../android/src/com/chen/chainradar/ModelStore.java','utf8');
for(const k of ['normalizeSha','[0-9a-f]{64}','expectedFromRepo','gitBlobSha1','Content-Range','api/models/']) assert(java.includes(k),k);
assert(!java.includes('SHA256哈希对不上，已删除换地址重下'),'old misleading error gone');
// 目录里无固定哈希的模型文件都带 repo/path，可取官方登记哈希
for(const mod of m.CATALOG){ for(const f of mod.files){ if(!f.sha256 && f.cn && f.cn.includes('hf-mirror')) assert(f.repo&&f.path,mod.id+' '+f.name+' repo/path'); } }
console.log('test-v341 passed');
