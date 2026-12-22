import Link from "next/link";
import Eyebrow from "@/components/ui/Eyebrow";

// THE FREE 3D RENDER OFFER, on /fitout and every /fitout/[slug] page.
//
// The January fit-out ads lead with this offer, so every page an ad can land on
// has to repeat it in the same words and send the click to the same place: the
// brief wizard at /fitout-solution#brief, which is where a design request is
// actually captured (HubSpot + the internal email). There is no second form.
//
// What the visitor gets is stated as three concrete deliverables rather than
// "a free design", because "what exactly do I get?" is the question that stops
// someone filling in a form for a free thing. Everything else on this card is
// already said on /fitout-solution (free, no deposit, no obligation, a phone
// photo of a sketch is enough), so the two pages cannot drift into promising
// different things.
const deliverables = [
  ["3D render", "See the finished floor before a single piece is ordered."],
  ["2D layout", "A measured plan showing where every piece of equipment sits."],
  ["Equipment list", "Everything on the floor, itemised and ready to price."],
] as const;

export default function FreeRenderOffer({
  eyebrow = "Free Design Offer",
  className = "",
}: {
  /** Lets a market page name itself, e.g. "Pilates Studio Fitouts". */
  eyebrow?: string;
  className?: string;
}) {
  return (
    <section id="free-3d-render" className={`bg-smoke ${className}`}>
      <div className="container-mk py-16 lg:py-20 grid lg:grid-cols-2 gap-12 items-center">
        <div>
          <Eyebrow className="mb-4">{eyebrow}</Eyebrow>
          <h2 className="text-3xl lg:text-4xl font-bold">Get a free 3D render of your floor</h2>
          <p className="mt-4 text-ash leading-relaxed max-w-xl">
            Send us your floor dimensions and what the space needs to do. Our design team lays it
            out and sends you a 3D render, a 2D layout and the equipment list to go with it. Free,
            with no deposit and no obligation.
          </p>
          <Link href="/fitout-solution#brief" className="btn btn-accent mt-8">
            Get My Free 3D Render
          </Link>
          <p className="mt-4 text-sm text-ash">
            No floor plan? A phone photo of a sketch with the wall lengths on it is enough to start.
          </p>
        </div>

        <ol className="grid gap-px bg-line border border-line">
          {deliverables.map(([title, body], i) => (
            <li key={title} className="bg-white p-6 flex gap-5">
              <span className="font-mono text-sm text-accent-600 pt-0.5" aria-hidden>
                {String(i + 1).padStart(2, "0")}
              </span>
              <div>
                <h3 className="text-lg font-bold">{title}</h3>
                <p className="mt-1 text-ash text-sm leading-relaxed">{body}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
