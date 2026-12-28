import type { FileGroup, GitHubDetails } from '../shared/api/index.js'
import { EXAMPLE_FILES } from './example-files.js'
import type { PrMeta, ReviewSessionRecord, Reviews } from './reviews.js'

/**
 * The example's repository. GitHub allows no dot in the name of an owner, so no real repository has this name, and
 * everything that would lead to GitHub checks `isExample` first.
 */
export const EXAMPLE = { owner: 'example.diffity', repo: 'shop', prNumber: 42 } as const

/** Whether a session, or anything else with a repository's owner, is of the invented example. */
export function isExample({ owner }: { owner: string }): boolean {
  return owner.toLowerCase() === EXAMPLE.owner
}

export interface ExampleCommits {
  baseSha: string
  headSha: string
}

/** The refs of the example's repository that hold its base and its head. */
export const EXAMPLE_REFS = ['refs/heads/main', `refs/pull/${EXAMPLE.prNumber}/head`] as const

const TITLE = 'feat: free shipping over a set order value'
const AUTHOR = 'alex.example'
const REVIEWER = 'robin.example'
const AGENT = { name: 'Example agent', type: 'agent' } as const
const HOUR_MS = 60 * 60 * 1000

const PR_BODY = `Many customers ask why a small and a large order cost the same to ship. With this change, standard shipping is free when the customer pays 50.00 or more for the goods. What counts is the price after the discount.

- The value is in \`config/shop.json\`.
- The cart page shows how much is missing.
- Express shipping costs the same as before.`

/**
 * Both commits as `git fast-import` reads them. The names, dates and texts are fixed, so the shas are the same
 * wherever this runs.
 */
export function exampleHistory(): string {
  const [baseRef, headRef] = EXAMPLE_REFS
  const { base, head } = EXAMPLE_FILES
  const changed = Object.entries(head).filter(([path, text]) => base[path] !== text)
  return (
    commit(baseRef, 'Add discount codes', '2026-01-05T09:00:00Z', Object.entries(base)) +
    commit(headRef, TITLE, '2026-01-06T09:00:00Z', changed, baseRef)
  )
}

function commit(
  ref: string,
  message: string,
  at: string,
  files: [path: string, text: string][],
  parent?: string,
): string {
  const who = `${AUTHOR} <alex@example.com> ${Date.parse(at) / 1000} +0000`
  return [
    `commit ${ref}\nauthor ${who}\ncommitter ${who}\n${data(message)}`,
    ...(parent ? [`from ${parent}\n`] : []),
    ...files.map(([path, text]) => `M 100644 inline ${path}\n${data(text)}`),
  ].join('')
}

function data(text: string): string {
  return `data ${Buffer.byteLength(text)}\n${text}\n`
}

export function examplePrMeta(now: number): PrMeta {
  return {
    title: TITLE,
    // The pull request is on no site, so there is nothing to link to.
    url: '',
    createdAt: new Date(now - 26 * HOUR_MS).toISOString(),
    author: AUTHOR,
    body: PR_BODY,
    headRef: 'free-shipping',
    baseRef: 'main',
  }
}

/** What GitHub would add to the stored details: the other reviewer's verdict and the number of comments. */
export function exampleReviews(
  session: ReviewSessionRecord,
): Pick<GitHubDetails, 'commentCount' | 'reviews'> {
  return {
    commentCount: 1,
    reviews: [
      {
        author: REVIEWER,
        isBot: false,
        state: 'APPROVED',
        body: '',
        submittedAt: new Date(Date.parse(session.createdAt) - 2 * HOUR_MS).toISOString(),
      },
    ],
  }
}

interface ExampleStep {
  filePath: string
  startLine: number
  endLine: number
  annotation: string
  body: string
}

const FINDINGS = [
  {
    filePath: 'src/pricing/shipping.ts',
    startLine: 18,
    endLine: 20,
    body: `P1: Shipping is free for an order that costs less than 50.00 after its discount. \`shippingPrice\` compares the price before the discount. The README has this case: goods for 52.00 with a discount of 5.20 cost the customer 46.80, so shipping must cost 4.90. The cart page shows “Free” instead, and below it “Spend 3.20 more to get free standard shipping”. Compare the price after the discount:

\`\`\`ts
if (cart.shippingMethod === 'standard' && orderValue(cart) >= shop.freeShippingFrom) {
\`\`\``,
  },
  {
    filePath: 'src/pricing/shipping.test.ts',
    startLine: 46,
    endLine: 49,
    body: 'P3: No test checks the shipping price of an order with a discount. Only `missingForFreeShipping` is tested with a discount (line 59), so the tests pass although `shippingPrice` leaves it out. Add a test that `shippingPrice` returns 490 for `cartWorth(5200, { discount: 520 })`.',
  },
]

const DECISIONS: (ExampleStep & { question?: string; answer?: string })[] = [
  {
    filePath: 'src/components/cart-summary.tsx',
    startLine: 49,
    endLine: 52,
    annotation: 'Express shipping is never free, and the cart page points to standard shipping',
    body: `*A decision is a choice in the change that users will notice. You agree with it, or you write a question to the author.*

**For customers:** an order of 50.00 or more still pays 12.90 for express shipping. The cart page then says that standard shipping is free.

**Not taken:** making express shipping cheaper for these orders too.

**Tests:** “is charged for express, whatever the order value” checks the price. No test checks the sentence on the page.`,
  },
  {
    filePath: 'src/api/cart-totals.ts',
    startLine: 18,
    endLine: 25,
    annotation: 'An empty cart says nothing about free shipping',
    body: `**For customers:** the page tells them about free shipping only once something is in the cart.

**Not taken:** showing “Spend 50.00 more to get free standard shipping” in an empty cart.

**Tests:** none. The tests cover \`shipping.ts\`, and the choice is made in the API route.`,
    question: 'What does the page of an empty cart show now?',
    answer:
      'The same as before this change: 0.00 for the goods, 4.90 for shipping, and 4.90 in total. `FreeShippingNote` in `cart-summary.tsx` (line 34) shows nothing when `missingForFreeShipping` is null.',
  },
]

const INTERFACES: ExampleStep[] = [
  {
    filePath: 'src/shared/cart.ts',
    startLine: 23,
    endLine: 26,
    annotation: 'The totals of a cart have two new fields',
    body: `\`GET /api/carts/:id/totals\` answers with this type:

\`\`\`diff
 export interface CartTotals {
   goods: number
   discount: number
   shipping: number
   total: number
+  freeShippingFrom: number
+  missingForFreeShipping: number | null
 }
\`\`\`

**Called by:** the cart page only. It uses both new fields.

**Breaks a caller:** no. The four fields from before are unchanged.`,
  },
]

/** The files in the order to read them, with what to look for in each. */
const READING_ORDER: ExampleStep[] = [
  {
    filePath: 'src/shared/cart.ts',
    startLine: 20,
    endLine: 27,
    annotation: 'The data that everything uses',
    body: 'A cart, and the totals that the API sends for it. Every amount is in cents.',
  },
  {
    filePath: 'config/shop.json',
    startLine: 3,
    endLine: 3,
    annotation: 'The value: 50.00',
    body: 'The price rule and the API route both read the value from here.',
  },
  {
    filePath: 'src/pricing/shipping.ts',
    startLine: 11,
    endLine: 27,
    annotation: 'The price rule',
    body: 'Two amounts matter here: the price of the goods before the discount and after it. See which of them each function compares.',
  },
  {
    filePath: 'src/pricing/shipping.test.ts',
    startLine: 42,
    endLine: 53,
    annotation: 'What is tested',
    body: 'The cases around 50.00, and express shipping.',
  },
  {
    filePath: 'src/api/cart-totals.ts',
    startLine: 17,
    endLine: 26,
    annotation: 'The first use of the rule',
    body: 'The route works out every amount, so that the page only shows them.',
  },
  {
    filePath: 'src/components/cart-summary.tsx',
    startLine: 32,
    endLine: 53,
    annotation: 'What the customer sees',
    body: 'One sentence for each case: something is missing, express shipping is chosen, or shipping is free.',
  },
  {
    filePath: 'README.md',
    startLine: 16,
    endLine: 27,
    annotation: 'The rule in words',
    body: 'The table says what an order with a discount should cost.',
  },
]

const GROUPS: FileGroup[] = [
  {
    title: 'Price rule',
    files: ['src/pricing/shipping.ts', 'src/pricing/shipping.test.ts'],
    note: 'Decides when shipping is free. Read this group closely: both findings are in it.',
  },
  {
    title: 'Cart page',
    files: ['src/components/cart-summary.tsx'],
    note: 'Shows “Free” as the price of shipping, or how much is missing. It does not calculate prices.',
  },
  {
    title: 'API',
    files: ['src/shared/cart.ts', 'src/api/cart-totals.ts'],
    note: 'Sends two more fields with the totals of a cart. The fields from before are unchanged.',
  },
  {
    title: 'Setting and README',
    files: ['config/shop.json', 'README.md'],
    note: 'Sets the value to 50.00 and describes the rule. Neither file has any logic.',
    example: { file: 'config/shop.json', line: 3, endLine: 3 },
  },
]

/**
 * Writes the invented review into the empty session: findings, a walkthrough with its question, groups, and the
 * other reviewer's comment. The review counts as finished only at the end, so one cut short can be told apart.
 */
export async function fillExample(
  reviews: Reviews,
  session: ReviewSessionRecord,
  reader: { name: string },
  now = Date.now(),
): Promise<void> {
  const { userId, id: sessionId } = session
  const own = { userId, sessionId, side: 'new' as const }
  await reviews.startReview(userId, sessionId, '')

  for (const { filePath, startLine, endLine, body } of FINDINGS) {
    await reviews.createThread({ ...own, filePath, startLine, endLine, body, author: AGENT })
  }
  await reviews.createThread({
    ...own,
    filePath: 'src/components/cart-summary.tsx',
    startLine: 41,
    endLine: 45,
    body: 'Can the progress bar be as wide as the cart? On a phone it is short and hard to read.',
    author: { name: REVIEWER, type: 'user' },
    githubCommentId: 1,
    createdAt: new Date(now - 2 * HOUR_MS).toISOString(),
  })

  const tour = await reviews.createTour(
    userId,
    sessionId,
    'Walkthrough',
    'The data first, then the price rule and its tests, and then the places that use it.',
  )
  for (const { question, answer, ...decision } of DECISIONS) {
    const step = await reviews.addTourStep(userId, tour.id, { ...decision, kind: 'decision' })
    if (question && answer) {
      const thread = await reviews.createThread({
        ...own,
        filePath: decision.filePath,
        startLine: decision.startLine,
        endLine: decision.endLine,
        body: question,
        author: { name: reader.name, type: 'user' },
        kind: 'aside',
        stepId: step.id,
      })
      const reply = await reviews.addReply(userId, thread.id, answer, AGENT, 'aside')
      // The reader asked nothing themself, so nothing waits for them to read it.
      await reviews.markAnswerSeen(userId, thread.id, reply.id)
    }
  }
  for (const step of INTERFACES) {
    await reviews.addTourStep(userId, tour.id, { ...step, kind: 'interface' })
  }
  for (const step of READING_ORDER) {
    await reviews.addTourStep(userId, tour.id, { ...step, kind: 'stop' })
  }
  await reviews.updateTourStatus(userId, tour.id, 'ready')
  await reviews.setFileGroups(userId, sessionId, GROUPS)
  await reviews.finishReview(userId, sessionId)
}
