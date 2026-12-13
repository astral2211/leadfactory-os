#!/usr/bin/env node
// Récupère les transcriptions (sous-titres) des vidéos d'un compte TikTok via Apify.
//
// Usage :
//   APIFY_TOKEN=apify_api_xxx node scripts/tiktok-transcripts.mjs <username> [nombre_videos]
//   ex : APIFY_TOKEN=apify_api_xxx node scripts/tiktok-transcripts.mjs khaby.lame 250
//
// Sortie : dossier tiktok-<username>/ avec
//   - un .txt par vidéo
//   - transcripts.csv (url, date, vues, description, transcription)
//   - transcripts.md  (tout dans un seul fichier, pratique à donner à une IA)

import { ApifyClient } from 'apify-client';
import fs from 'node:fs/promises';
import path from 'node:path';

const TOKEN = process.env.APIFY_TOKEN;
const ACTOR = process.env.APIFY_ACTOR_TIKTOK ?? 'clockworks/tiktok-scraper';
const username = (process.argv[2] ?? '').replace(/^@/, '').trim();
const maxVideos = Number(process.argv[3] ?? 250);

if (!TOKEN) throw new Error('Définis APIFY_TOKEN (Apify Console → Settings → API & Integrations)');
if (!username) throw new Error('Usage : node scripts/tiktok-transcripts.mjs <username> [nombre_videos]');

const client = new ApifyClient({ token: TOKEN });

// 1. Scraper le profil avec les sous-titres
console.log(`▶ Scraping @${username} (${maxVideos} vidéos max) avec ${ACTOR}…`);
const run = await client.actor(ACTOR).call({
  profiles: [username],
  profileScrapeSections: ['videos'],
  profileSorting: 'latest',
  resultsPerPage: maxVideos,
  shouldDownloadSubtitles: true,
  shouldDownloadVideos: false,
  shouldDownloadCovers: false,
});
console.log(`  run ${run.id} : ${run.status} (coût ≈ ${run.usageTotalUsd ?? '?'} $)`);

const { items } = await client.dataset(run.defaultDatasetId).listItems({ clean: true });
console.log(`  ${items.length} vidéos récupérées`);

// 2. Télécharger et nettoyer chaque fichier de sous-titres (WebVTT)
function vttToText(vtt) {
  const lines = vtt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l !== 'WEBVTT' && !l.includes('-->') && !/^\d+$/.test(l) && !/^(NOTE|Kind:|Language:)/.test(l))
    .map((l) => l.replace(/<[^>]+>/g, ''));
  // les sous-titres auto répètent souvent la ligne précédente
  return lines.filter((l, i) => l !== lines[i - 1]).join(' ').replace(/\s+/g, ' ').trim();
}

function pickSubtitle(item) {
  const links = item.videoMeta?.subtitleLinks ?? item.subtitleLinks ?? [];
  if (!links.length) return null;
  const pref = ['fra', 'fr', 'eng', 'en'];
  const lang = (l) => String(l.language ?? l.languageCodeName ?? '').toLowerCase();
  return links.find((l) => pref.some((p) => lang(l).startsWith(p))) ?? links[0];
}

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

const outDir = path.resolve(`tiktok-${username}`);
await fs.mkdir(outDir, { recursive: true });

const rows = [];
let withTranscript = 0;
for (const [i, item] of items.entries()) {
  const sub = pickSubtitle(item);
  let transcript = '';
  if (sub) {
    const url = sub.downloadLink ?? sub.tiktokLink ?? sub.url;
    try {
      transcript = vttToText(await fetchText(url));
    } catch (e) {
      console.warn(`  ⚠ ${item.webVideoUrl} : sous-titres illisibles (${e.message})`);
    }
  }
  if (transcript) withTranscript++;

  const row = {
    url: item.webVideoUrl ?? '',
    date: item.createTimeISO ?? '',
    vues: item.playCount ?? '',
    likes: item.diggCount ?? '',
    description: item.text ?? '',
    transcription: transcript,
  };
  rows.push(row);
  const id = item.id ?? String(i + 1).padStart(3, '0');
  await fs.writeFile(
    path.join(outDir, `${row.date.slice(0, 10)}_${id}.txt`),
    `${row.url}\n${row.date} · ${row.vues} vues\n\nDESCRIPTION :\n${row.description}\n\nSCRIPT :\n${transcript || '(pas de sous-titres disponibles)'}\n`,
  );
}

// 3. Exports groupés
const csvCell = (v) => `"${String(v).replace(/"/g, '""')}"`;
const header = Object.keys(rows[0] ?? { url: '' });
await fs.writeFile(
  path.join(outDir, 'transcripts.csv'),
  '﻿' + [header.join(','), ...rows.map((r) => header.map((h) => csvCell(r[h])).join(','))].join('\n'),
);
await fs.writeFile(
  path.join(outDir, 'transcripts.md'),
  rows
    .map((r, i) => `## ${i + 1}. ${r.date.slice(0, 10)} — ${r.vues} vues\n${r.url}\n\n**Description :** ${r.description}\n\n**Script :** ${r.transcription || '_(aucun)_'}\n`)
    .join('\n---\n\n'),
);

console.log(`✔ ${withTranscript}/${rows.length} vidéos avec script → ${outDir}`);
if (withTranscript < rows.length) {
  console.log(`  Les ${rows.length - withTranscript} vidéos sans sous-titres TikTok devront passer par un actor de transcription audio (Whisper).`);
}
