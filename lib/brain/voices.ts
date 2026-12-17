// The AI calling agent's voices, per language. The source of truth is the voice platform's
// backend/app/core/pipelines.py (LANGUAGES); this mirror lets the platform offer a voice picker and
// validate a choice without reaching the voice platform. Keep it in step with pipelines.py.
//
// voice_id is a Sarvam persona id; it is only valid for its own language, so the picker groups by
// language and a saved choice stores both the voice id and its language (the voice platform rejects a
// voice that does not match the language).

export type Voice = { id: string; name: string; gender: "female" | "male" };
export type VoiceLanguage = { language: string; label: string; voices: Voice[] };

// Default: Ritu (Hindi, Sarvam). Anshika (Hinglish, ElevenLabs) was the default until 17 Dec 2026, but
// she belongs to another ElevenLabs account, so every call with her failed (voice_id_does_not_exist).
export const DEFAULT_LANGUAGE = "hindi";
export const DEFAULT_VOICE_ID = "ritu_hi_conversation";

// Only the languages the voice platform has enabled (pipelines.py `_ON`). The first voice of each is its
// default, matching pipelines.default_voice (first of the list).
//
// Hinglish is left out: the voice platform speaks it with ElevenLabs, and its only voice (Anshika,
// XO3tSLyh5E7dEilRBQJG) is not in our ElevenLabs account. To bring it back, add a voice to that account,
// put it in the voice platform's Hinglish list, and add a "hinglish" entry here with its id.
// A project that saved Anshika falls back to the default (findVoice no longer knows her id).
export const VOICE_LANGUAGES: VoiceLanguage[] = [
  {
    language: "hindi",
    label: "Hindi",
    voices: [
      { id: "ritu_hi_conversation", name: "Ritu", gender: "female" },
      { id: "rahul_hi_conversational", name: "Rahul", gender: "male" },
      { id: "kavya_hi_conversational", name: "Kavya", gender: "female" },
      { id: "aditya_hi_conversational", name: "Aditya", gender: "male" },
      { id: "simran_hi_conversation", name: "Simran", gender: "female" },
      { id: "amit_hi_conversational", name: "Amit", gender: "male" },
    ],
  },
  {
    language: "english",
    label: "English (Indian)",
    voices: [
      { id: "simran_en_conversation", name: "Simran", gender: "female" },
      { id: "dev_en_conversational", name: "Dev", gender: "male" },
      { id: "neha_en_customer", name: "Neha", gender: "female" },
      { id: "deven_en_conversation", name: "Deven", gender: "male" },
    ],
  },
  {
    language: "marathi",
    label: "Marathi",
    voices: [
      { id: "ishita_mr_conversational", name: "Ishita", gender: "female" },
      { id: "nilesh_mr_conversation", name: "Nilesh", gender: "male" },
      { id: "neha_mr_narration", name: "Neha", gender: "female" },
      { id: "soham_mr_narration", name: "Soham", gender: "male" },
    ],
  },
  {
    language: "telugu",
    label: "Telugu",
    voices: [
      { id: "kavitha_te_conversation", name: "Kavitha", gender: "female" },
      { id: "pooja_te_conversation", name: "Pooja", gender: "female" },
      { id: "tarun_te_narration", name: "Tarun", gender: "male" },
    ],
  },
  {
    language: "kannada",
    label: "Kannada",
    voices: [
      { id: "chaitra_kn_conversation", name: "Chaitra", gender: "female" },
      { id: "chetan_kn_conversation", name: "Chetan", gender: "male" },
      { id: "suchitra_kn_narration", name: "Suchitra", gender: "female" },
    ],
  },
  {
    language: "punjabi",
    label: "Punjabi",
    voices: [
      { id: "anand_pa_conversation", name: "Anand", gender: "male" },
      { id: "harpreet_pa_narration", name: "Harpreet", gender: "female" },
      { id: "jaspal_pa_banking", name: "Jaspal", gender: "male" },
    ],
  },
  {
    language: "tamil",
    label: "Tamil",
    voices: [
      { id: "vijay_ta_narration", name: "Vijay", gender: "male" },
      { id: "gokul_ta_narration", name: "Gokul", gender: "male" },
    ],
  },
  {
    language: "bengali",
    label: "Bengali",
    voices: [
      { id: "arnab_bn_conversation", name: "Arnab", gender: "male" },
      { id: "roopa_bn_conversational", name: "Roopa", gender: "female" },
    ],
  },
  {
    language: "gujarati",
    label: "Gujarati",
    voices: [
      { id: "bhavik_gu_conversation", name: "Bhavik", gender: "male" },
      { id: "pooja_gu_conversational", name: "Pooja", gender: "female" },
    ],
  },
];

export type ChosenVoice = { voiceId: string; language: string };

/** The voice for a stored id, with its language. Null when the id is not one we know (so it is rejected). */
export function findVoice(voiceId: string): { voice: Voice; language: VoiceLanguage } | null {
  for (const language of VOICE_LANGUAGES) {
    const voice = language.voices.find((v) => v.id === voiceId);
    if (voice) return { voice, language };
  }
  return null;
}

/** The chosen voice, falling back to the default when nothing (or something unknown) is stored. */
export function voiceChoice(voiceId: string | null | undefined): ChosenVoice {
  const id = (voiceId ?? "").trim();
  const found = id ? findVoice(id) : null;
  if (!found) return { voiceId: DEFAULT_VOICE_ID, language: DEFAULT_LANGUAGE };
  return { voiceId: found.voice.id, language: found.language.language };
}

/** A short label like "Simran · English (Indian)" for a stored voice id. */
export function voiceLabel(voiceId: string | null | undefined): string {
  const found = findVoice((voiceId ?? "").trim() || DEFAULT_VOICE_ID);
  if (!found) return "Default voice";
  return `${found.voice.name} · ${found.language.label}`;
}
