"use client";

import { useState } from "react";
import { useCart, type CartItem } from "@/components/cart/CartProvider";
import { trackAddToCart } from "@/lib/analytics";

/**
 * One-tap Add to Cart on a listing card, for products with nothing to choose
 * (no sizes). Adds one, opens the drawer so the shopper sees it land, and
 * leaves quantity to the cart. Ranges never get this: see EnrichedProduct.addable.
 */
export default function CardAddToCart({ item }: { item: Omit<CartItem, "qty"> }) {
  const { add, openDrawer, locked } = useCart();
  const [added, setAdded] = useState(false);

  return (
    <button
      type="button"
      disabled={locked}
      onClick={() => {
        add(item, 1);
        trackAddToCart({ id: item.id, name: item.name, price: item.price }, 1);
        openDrawer();
        setAdded(true);
        setTimeout(() => setAdded(false), 2000);
      }}
      className="mt-3 w-full border border-ink py-2.5 font-mono text-[11px] uppercase tracking-widest text-ink transition-colors hover:bg-ink hover:text-white disabled:opacity-50"
    >
      {added ? "Added ✓" : "Add to cart"}
    </button>
  );
}
