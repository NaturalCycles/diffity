/** Each file's text at the example's base and at its head, by path. */
export interface ExampleFiles {
  base: Record<string, string>
  head: Record<string, string>
}

const README_BASE = `# Shop

The web shop: a cart, a checkout, and the prices they show.

Every amount in the code, in the API, and in \`config/shop.json\` is a whole number of cents.

## Shipping

| Method   | Price |
| -------- | ----- |
| Standard | 4.90  |
| Express  | 12.90 |

## Tests

Run the tests with \`node --test\`.
`

const README_HEAD = `# Shop

The web shop: a cart, a checkout, and the prices they show.

Every amount in the code, in the API, and in \`config/shop.json\` is a whole number of cents.

## Shipping

| Method   | Price |
| -------- | ----- |
| Standard | 4.90  |
| Express  | 12.90 |

### Free shipping

Standard shipping is free when the customer pays 50.00 or more for the goods, after the discount:

| Goods | Discount | The customer pays | Standard shipping |
| ----- | -------- | ----------------- | ----------------- |
| 49.99 | none     | 49.99             | 4.90              |
| 50.00 | none     | 50.00             | free              |
| 52.00 | 5.20     | 46.80             | 4.90              |

Express shipping is never free. To change the value of 50.00, set \`freeShippingFrom\` in
\`config/shop.json\`.

## Tests

Run the tests with \`node --test\`.
`

const PACKAGE = `{
  "name": "shop",
  "private": true,
  "type": "module"
}
`

const CONFIG_BASE = `{
  "currency": "EUR",
  "productsPerPage": 24
}
`

const CONFIG_HEAD = `{
  "currency": "EUR",
  "freeShippingFrom": 5000,
  "productsPerPage": 24
}
`

const CART_TYPES_BASE = `/** Every amount is in cents. */
export interface CartLine {
  product: string
  unitPrice: number
  quantity: number
}

export type ShippingMethod = 'standard' | 'express'

export interface Cart {
  lines: CartLine[]
  /** What the customer's discount code takes off the price of the goods. */
  discount: number
  shippingMethod: ShippingMethod
}

/** The answer of GET /api/carts/:id/totals. */
export interface CartTotals {
  goods: number
  discount: number
  shipping: number
  total: number
}
`

const CART_TYPES_HEAD = `/** Every amount is in cents. */
export interface CartLine {
  product: string
  unitPrice: number
  quantity: number
}

export type ShippingMethod = 'standard' | 'express'

export interface Cart {
  lines: CartLine[]
  /** What the customer's discount code takes off the price of the goods. */
  discount: number
  shippingMethod: ShippingMethod
}

/** The answer of GET /api/carts/:id/totals. */
export interface CartTotals {
  goods: number
  discount: number
  shipping: number
  total: number
  /** The order value from which standard shipping is free. */
  freeShippingFrom: number
  /** What the customer still has to spend to get it. Null for an empty cart. */
  missingForFreeShipping: number | null
}
`

const FORMAT_MONEY = `/** 1290 becomes "12.90". */
export function formatMoney(cents: number): string {
  return (cents / 100).toFixed(2)
}
`

const CARTS = `import type { Cart } from '../shared/cart.ts'

const carts = new Map<string, Cart>()

export async function findCart(id: string): Promise<Cart | null> {
  return carts.get(id) ?? null
}

export async function saveCart(id: string, cart: Cart): Promise<void> {
  carts.set(id, cart)
}
`

const SHIPPING_BASE = `import type { Cart, ShippingMethod } from '../shared/cart.ts'

const PRICES: Record<ShippingMethod, number> = { standard: 490, express: 1290 }

/** The price of everything in the cart, before the discount. */
export function goodsValue(cart: Cart): number {
  return cart.lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0)
}

/** What the customer pays for shipping. */
export function shippingPrice(cart: Cart): number {
  return PRICES[cart.shippingMethod]
}
`

const SHIPPING_HEAD = `import shop from '../../config/shop.json' with { type: 'json' }
import type { Cart, ShippingMethod } from '../shared/cart.ts'

const PRICES: Record<ShippingMethod, number> = { standard: 490, express: 1290 }

/** The price of everything in the cart, before the discount. */
export function goodsValue(cart: Cart): number {
  return cart.lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0)
}

/** What the customer pays for the goods: their price after the discount, never less than zero. */
export function orderValue(cart: Cart): number {
  return Math.max(0, goodsValue(cart) - cart.discount)
}

/** What the customer pays for shipping. Standard shipping is free from a set order value. */
export function shippingPrice(cart: Cart): number {
  if (cart.shippingMethod === 'standard' && goodsValue(cart) >= shop.freeShippingFrom) {
    return 0
  }
  return PRICES[cart.shippingMethod]
}

/** What the customer still has to spend to get free standard shipping. */
export function missingForFreeShipping(cart: Cart): number {
  return Math.max(0, shop.freeShippingFrom - orderValue(cart))
}
`

const SHIPPING_TEST_BASE = `import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Cart } from '../shared/cart.ts'
import { goodsValue, shippingPrice } from './shipping.ts'

function cartWith(change: Partial<Cart>): Cart {
  return {
    lines: [{ product: 'mug', unitPrice: 1200, quantity: 2 }],
    discount: 0,
    shippingMethod: 'standard',
    ...change,
  }
}

describe('goodsValue', () => {
  it('adds up every line of the cart', () => {
    assert.equal(goodsValue(cartWith({})), 2400)
  })
})

describe('shippingPrice', () => {
  it('is the price of the chosen method', () => {
    assert.equal(shippingPrice(cartWith({ shippingMethod: 'standard' })), 490)
    assert.equal(shippingPrice(cartWith({ shippingMethod: 'express' })), 1290)
  })
})
`

const SHIPPING_TEST_HEAD = `import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Cart } from '../shared/cart.ts'
import { goodsValue, missingForFreeShipping, orderValue, shippingPrice } from './shipping.ts'

function cartWith(change: Partial<Cart>): Cart {
  return {
    lines: [{ product: 'mug', unitPrice: 1200, quantity: 2 }],
    discount: 0,
    shippingMethod: 'standard',
    ...change,
  }
}

/** One product for the whole amount, in cents. */
function cartWorth(amount: number, change: Partial<Cart> = {}): Cart {
  return cartWith({ lines: [{ product: 'lamp', unitPrice: amount, quantity: 1 }], ...change })
}

describe('goodsValue', () => {
  it('adds up every line of the cart', () => {
    assert.equal(goodsValue(cartWith({})), 2400)
  })
})

describe('orderValue', () => {
  it('takes the discount off', () => {
    assert.equal(orderValue(cartWorth(5200, { discount: 520 })), 4680)
  })

  it('is never less than zero', () => {
    assert.equal(orderValue(cartWorth(1000, { discount: 1500 })), 0)
  })
})

describe('shippingPrice', () => {
  it('is the price of the chosen method', () => {
    assert.equal(shippingPrice(cartWith({ shippingMethod: 'standard' })), 490)
    assert.equal(shippingPrice(cartWith({ shippingMethod: 'express' })), 1290)
  })

  it('is charged one cent below the free shipping value', () => {
    assert.equal(shippingPrice(cartWorth(4999)), 490)
  })

  it('is zero from the free shipping value on', () => {
    assert.equal(shippingPrice(cartWorth(5000)), 0)
    assert.equal(shippingPrice(cartWorth(5001)), 0)
  })

  it('is charged for express, whatever the order value', () => {
    assert.equal(shippingPrice(cartWorth(9000, { shippingMethod: 'express' })), 1290)
  })
})

describe('missingForFreeShipping', () => {
  it('is what the order still needs, after the discount', () => {
    assert.equal(missingForFreeShipping(cartWorth(4000)), 1000)
    assert.equal(missingForFreeShipping(cartWorth(5200, { discount: 520 })), 320)
  })

  it('is zero once the order has reached the value', () => {
    assert.equal(missingForFreeShipping(cartWorth(5000)), 0)
  })
})
`

const API_BASE = `import { findCart } from '../data/carts.ts'
import { goodsValue, shippingPrice } from '../pricing/shipping.ts'
import type { CartTotals } from '../shared/cart.ts'

/** GET /api/carts/:id/totals */
export async function getCartTotals(cartId: string): Promise<Response> {
  const cart = await findCart(cartId)
  if (!cart) {
    return Response.json({ error: 'There is no such cart' }, { status: 404 })
  }
  const goods = goodsValue(cart)
  const shipping = shippingPrice(cart)
  const totals: CartTotals = {
    goods,
    discount: cart.discount,
    shipping,
    total: Math.max(0, goods - cart.discount) + shipping,
  }
  return Response.json(totals)
}
`

const API_HEAD = `import shop from '../../config/shop.json' with { type: 'json' }
import { findCart } from '../data/carts.ts'
import {
  goodsValue,
  missingForFreeShipping,
  orderValue,
  shippingPrice,
} from '../pricing/shipping.ts'
import type { CartTotals } from '../shared/cart.ts'

/** GET /api/carts/:id/totals */
export async function getCartTotals(cartId: string): Promise<Response> {
  const cart = await findCart(cartId)
  if (!cart) {
    return Response.json({ error: 'There is no such cart' }, { status: 404 })
  }
  const shipping = shippingPrice(cart)
  const isEmpty = cart.lines.length === 0
  const totals: CartTotals = {
    goods: goodsValue(cart),
    discount: cart.discount,
    shipping,
    total: orderValue(cart) + shipping,
    freeShippingFrom: shop.freeShippingFrom,
    missingForFreeShipping: isEmpty ? null : missingForFreeShipping(cart),
  }
  return Response.json(totals)
}
`

const SUMMARY_BASE = `import type { CartTotals } from '../shared/cart.ts'
import { formatMoney } from '../shared/format-money.ts'

interface CartSummaryProps {
  totals: CartTotals
}

/** The prices under the cart: goods, discount, shipping, and what the customer pays in total. */
export function CartSummary({ totals }: CartSummaryProps) {
  return (
    <section aria-label="Prices">
      <dl>
        <dt>Goods</dt>
        <dd>{formatMoney(totals.goods)}</dd>
        {totals.discount > 0 && (
          <>
            <dt>Discount</dt>
            <dd>-{formatMoney(totals.discount)}</dd>
          </>
        )}
        <dt>Shipping</dt>
        <dd>{formatMoney(totals.shipping)}</dd>
        <dt>Total</dt>
        <dd>{formatMoney(totals.total)}</dd>
      </dl>
    </section>
  )
}
`

const SUMMARY_HEAD = `import type { CartTotals } from '../shared/cart.ts'
import { formatMoney } from '../shared/format-money.ts'

interface CartSummaryProps {
  totals: CartTotals
}

/** The prices under the cart: goods, discount, shipping, and what the customer pays in total. */
export function CartSummary({ totals }: CartSummaryProps) {
  return (
    <section aria-label="Prices">
      <dl>
        <dt>Goods</dt>
        <dd>{formatMoney(totals.goods)}</dd>
        {totals.discount > 0 && (
          <>
            <dt>Discount</dt>
            <dd>-{formatMoney(totals.discount)}</dd>
          </>
        )}
        <dt>Shipping</dt>
        <dd>{totals.shipping === 0 ? 'Free' : formatMoney(totals.shipping)}</dd>
        <dt>Total</dt>
        <dd>{formatMoney(totals.total)}</dd>
      </dl>
      <FreeShippingNote totals={totals} />
    </section>
  )
}

/** How far the order is from free shipping. Nothing for an empty cart. */
function FreeShippingNote({ totals }: CartSummaryProps) {
  const { freeShippingFrom, missingForFreeShipping: missing } = totals
  if (missing === null) {
    return null
  }
  if (missing > 0) {
    return (
      <>
        <p>Spend {formatMoney(missing)} more to get free standard shipping.</p>
        <progress
          aria-label="Progress to free shipping"
          max={freeShippingFrom}
          value={freeShippingFrom - missing}
        />
      </>
    )
  }
  if (totals.shipping > 0) {
    return <p>Choose standard shipping to get free shipping for this order.</p>
  }
  return <p>This order has free shipping.</p>
}
`

/** Files the change leaves alone, so that everything the changed files import exists. */
const UNCHANGED: Record<string, string> = {
  'package.json': PACKAGE,
  'src/data/carts.ts': CARTS,
  'src/shared/format-money.ts': FORMAT_MONEY,
}

/** The invented web shop before and after "free shipping over a set order value". */
export const EXAMPLE_FILES: ExampleFiles = {
  base: {
    ...UNCHANGED,
    'README.md': README_BASE,
    'config/shop.json': CONFIG_BASE,
    'src/api/cart-totals.ts': API_BASE,
    'src/components/cart-summary.tsx': SUMMARY_BASE,
    'src/pricing/shipping.test.ts': SHIPPING_TEST_BASE,
    'src/pricing/shipping.ts': SHIPPING_BASE,
    'src/shared/cart.ts': CART_TYPES_BASE,
  },
  head: {
    ...UNCHANGED,
    'README.md': README_HEAD,
    'config/shop.json': CONFIG_HEAD,
    'src/api/cart-totals.ts': API_HEAD,
    'src/components/cart-summary.tsx': SUMMARY_HEAD,
    'src/pricing/shipping.test.ts': SHIPPING_TEST_HEAD,
    'src/pricing/shipping.ts': SHIPPING_HEAD,
    'src/shared/cart.ts': CART_TYPES_HEAD,
  },
}
