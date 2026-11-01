// Only structured delivery/acceptance/stage changes or recorded percentage changes.
// Reading, resources, lease renewal and generic updatedAt do not establish progress.
export function progressState(task:any) {
  return {progress:task.progress, result:task.result, acceptanceCriteria:task.acceptanceCriteria,
    stages:[...new Set((task.tags||[]).filter((t:string)=>t.startsWith('stage-')))].sort()};
}
export function progressChange(before:any, after:any) {
  const fields=Object.keys(before).filter(key=>JSON.stringify(before[key])!==JSON.stringify(after[key]));
  return fields.length ? {fields,before,after} : null;
}
export function latestMeaningfulProgress(task:any) {
  let previous:number|null=null, latest:any=null;
  for(const event of task.history||[]) {
    if(event.change?.fields?.length) {
      latest={at:event.at,actor:event.actor,source:event.source||null,kind:'registered-change',change:event.change,note:event.note||''};
      if(event.change.fields.includes('progress')) previous=Number.isFinite(event.change.after?.progress) ? event.change.after.progress : null;
    }
    if(['progress','blocked','completed'].includes(event.type) && Number.isFinite(event.progress)) {
      if(previous!==null && previous!==event.progress)
        latest={at:event.at,actor:event.actor,source:event.source||null,kind:'registered-percentage',before:previous,after:event.progress,note:event.note||''};
      previous=event.progress;
    }
  }
  return latest;
}
