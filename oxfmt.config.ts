import { defineOxfmtConfig } from '@naturalcycles/dev-lib/cfg/oxfmt.config.js'

// oxlint-disable-next-line no-default-export
export default defineOxfmtConfig({
  ignorePatterns: [
    // Prompts the server sends to agents word for word; their line breaks are part of the text
    'src/server/*.md',
    // One checklist line per feature, each naming its test; wrapping would split the pairs
    'docs/features.md',
  ],
})
