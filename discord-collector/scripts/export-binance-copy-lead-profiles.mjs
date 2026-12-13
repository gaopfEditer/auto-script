#!/usr/bin/env node
import { refreshCopyLeadProfilesCatalog } from "../src/copy-lead-profiles-store.js";

const cat = await refreshCopyLeadProfilesCatalog();
console.log(
  `画像已写入 ${cat.leads?.length ?? 0} 位 · nextReviewAt=${cat.nextReviewAt}`,
);