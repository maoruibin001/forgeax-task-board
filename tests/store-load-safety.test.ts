import {expect,test} from 'bun:test';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('existing invalid JSON/schema fails closed without replacing the task store',async()=>{
  for(const source of ['{invalid-json','{"not":"task-array"}']) {
    const dir=await mkdtemp(join(tmpdir(),'test-board-store-safety-'));
    try {
      await writeFile(join(dir,'tasks.json'),source);
      const child=Bun.spawn([process.execPath,join(import.meta.dir,'../server.ts')],{env:{...process.env,TASK_BOARD_DATA_DIR:dir,PORT:'0',TASK_BOARD_HOST:'127.0.0.1'},stdout:'ignore',stderr:'ignore'});
      const result=await Promise.race([child.exited,Bun.sleep(1500).then(()=>null)]);
      if(result===null) {child.kill('SIGTERM');await child.exited;}
      expect(result).not.toBeNull();expect(result).not.toBe(0);
      expect(await readFile(join(dir,'tasks.json'),'utf8')).toBe(source);
    } finally {await rm(dir,{recursive:true,force:true});}
  }
});
