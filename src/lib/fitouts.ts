export type Fitout = {
  slug: string;
  name: string;
  blurb: string;
  image: string;
  intro: string;
  points: string[];
  /**
   * What the fit-out covers, as a grid under the overview. Optional: the older
   * market pages say it in `points` alone. The Pilates and physio pages carry it
   * because they are January ad landing pages and a visitor from an ad needs to
   * see the whole scope (layout, equipment, flooring, storage) on one screen.
   */
  scope?: { title: string; body: string }[];
};

export const fitouts: Fitout[] = [
  {
    slug: "boutique-fitness-fitout",
    name: "Boutique Fitness",
    blurb: "High-impact studio fitouts engineered for group energy and fast member throughput.",
    image: "/revl/wide-studio.jpg",
    intro:
      "Boutique studios live and die by atmosphere and reliability. We design floor layouts that move members through a session seamlessly, with equipment built to survive back-to-back classes.",
    points: [
      "Rigs, functional zones and conditioning gear laid out for group flow",
      "Custom branding and colourways to match your studio identity",
      "Hard-wearing finishes that hold up to constant high-intensity use",
    ],
  },
  {
    // Back from 12 Nov 2026. It was redirected to Independent Gym on 19 Oct and
    // its "commercial gym fit outs" ranking (position ~3, the site's strongest
    // non-brand query) went with it: Google read the new page as a different
    // topic. Same copy as before the rename, because that is what ranked.
    slug: "commercial-gym-fitout",
    name: "Commercial Gym",
    blurb: "Complete commercial gym solutions - from a single zone to a full multi-level facility.",
    image: "/home/fitouts.jpg",
    intro:
      "A commercial floor has to satisfy every member, from first-timers to serious lifters. We deliver a complete, cohesive fitout across strength, weightlifting, cardio and functional training.",
    points: [
      "End-to-end design, supply and installation",
      "Balanced equipment mix across every training modality",
      "Volume pricing and staged delivery to your build schedule",
    ],
  },
  {
    // Took over the Commercial Gym page on 19 Oct 2026 when Indie Iron
    // launched; since 12 Nov the two are separate pages again.
    slug: "independent-gym-fitout",
    name: "Independent Gym",
    blurb: "Fitouts for independently owned gyms - the commercial-grade gear the big networks run, built around your brand.",
    image: "/fitout/independent-gym.jpg",
    intro:
      "An independent gym wins members on its own name. We design, supply and install a complete floor across strength, weightlifting, cardio and functional training, with the same commercial-grade equipment we supply to large franchise networks, branded as yours.",
    points: [
      "End-to-end design, supply and installation, from a single zone to a full floor",
      "Your logo on the equipment, with a proof before anything is made",
      "Network buying power on free weights through Indie Iron, our buying group for independent gyms",
    ],
  },
  {
    slug: "franchise-gym-fitout",
    name: "Franchise Gym",
    blurb: "Brand-matched fitouts for franchise networks - specified once, rolled out club by club.",
    image: "/fernwood/pakenham/01.jpg",
    intro:
      "A franchise network is only as strong as its weakest club. We work with head office to lock in one equipment spec in the network's own colours, then supply each new club and refit against that spec, so every member walks into the same brand wherever they train.",
    points: [
      "Free weights produced in your network's colours and logo",
      "One approved spec, supplied identically to every club",
      "Franchisee ordering against head-office pricing, club by club",
    ],
  },
  {
    slug: "elite-sports-clubs-fitout",
    name: "Elite Sports Clubs",
    blurb: "Performance environments for professional athletes and high-performance programs.",
    image: "/fitout/sports-club.jpg",
    intro:
      "Elite programs demand equipment that performs under maximal load, day after day. We specify and build strength and conditioning spaces to the standard your athletes expect.",
    points: [
      "Competition-grade platforms, racks and bars",
      "Durable, calibrated equipment for measurable performance",
      "Layouts optimised for coached, high-throughput sessions",
    ],
  },
  {
    slug: "pt-studio-fitout",
    name: "PT Studio",
    blurb: "Compact, versatile studios that maximise revenue per square metre.",
    image: "/category/strength.jpg",
    intro:
      "A personal training studio needs to do a lot in a small footprint. We design flexible, multi-use spaces that let you coach any client, any session.",
    points: [
      "Versatile functional zones in a compact footprint",
      "Equipment that covers strength, conditioning and mobility",
      "Fast fitout so you can start training sooner",
    ],
  },
  {
    // Added 17 Dec 2026 for the January fit-out ads. Hero image is a placeholder
    // from the shared category set until we have photos of a reformer studio.
    slug: "pilates-studio-fitout",
    name: "Pilates Studio",
    blurb: "Reformer studio fitouts planned around your bed count, the flow between classes and everything that has to live off the floor.",
    image: "/category/body-weight.jpg",
    intro:
      "A reformer studio earns its money per bed, per class. We lay the room out around the number of beds you need and the space your instructors need to move between them, then supply the reformers, flooring and storage as one fitout, so the studio works from the first class.",
    points: [
      "Reformer layouts planned around bed count, clearances and instructor sightlines",
      "Flooring and storage specified with the beds, not added after them",
      "One supplier for reformers, flooring, storage and the small kit your classes use",
    ],
    scope: [
      {
        title: "Room layout",
        body: "Bed spacing, walkways and the instructor's position, planned from your floor dimensions and shown to you in 3D before you commit.",
      },
      {
        title: "Reformers",
        body: "Reformers from our own range, specified for the bed count your timetable needs.",
      },
      {
        title: "Flooring",
        body: "Flooring chosen for the room and the classes you run, specified alongside the beds rather than after them.",
      },
      {
        title: "Storage",
        body: "Wall and floor storage for boxes, boards, balls and bands, so the room resets quickly between classes.",
      },
      {
        title: "Small equipment",
        body: "Bands, balance equipment and the other accessories your classes use, on the same order as the beds.",
      },
      {
        title: "Install & service",
        body: "Delivered and installed as one coordinated job, backed by our 72-hour service SLA, in writing.",
      },
    ],
  },
  {
    // Added 17 Dec 2026 for the January fit-out ads. Hero image is a placeholder
    // (cable machine with bands on the wall) until we have photos of a clinic gym.
    slug: "physio-clinic-fitout",
    name: "Physio Clinic",
    blurb: "Rehab gym fitouts for physio and allied health clinics: strength and rehab equipment, flooring and storage, planned around how you treat.",
    image: "/category/cardio.jpg",
    intro:
      "A clinic gym has to work for a patient taking their first loaded steps and for an athlete getting ready to play again, often in the same hour. We lay the rehab space out around how your practitioners treat, then supply the strength and rehab equipment, flooring and storage as one fitout.",
    points: [
      "Rehab gym areas laid out for supervised sessions and clear lines of sight",
      "Strength, cable, band and balance equipment that covers early rehab through to return to sport",
      "Flooring and storage that keep a shared clinic space safe and tidy between patients",
    ],
    scope: [
      {
        title: "Rehab gym layout",
        body: "Treatment, exercise and supervision space planned from your floor dimensions and shown to you in 3D before you commit.",
      },
      {
        title: "Strength & cable equipment",
        body: "Racks, benches, dumbbells and cable machines from our range, scaled to the room and the patients you see.",
      },
      {
        title: "Rehab & balance equipment",
        body: "Bands, balance boards, stability trainers and bikes for graded loading and conditioning work.",
      },
      {
        title: "Flooring",
        body: "Rubber flooring under the strength area and a surface that suits the rest of the room, specified together.",
      },
      {
        title: "Storage",
        body: "Racks and wall storage that keep small equipment off the floor and the space clear between appointments.",
      },
      {
        title: "Install & service",
        body: "Delivered and installed as one coordinated job, backed by our 72-hour service SLA, in writing.",
      },
    ],
  },
  {
    slug: "schools-university-fitout",
    name: "Schools & University",
    blurb: "Safe, durable and inclusive training spaces for education and campus facilities.",
    image: "/fitout/school-gym.jpg",
    intro:
      "Education facilities need equipment that is safe, robust and suitable for a wide range of users. We deliver inclusive spaces built to institutional standards.",
    points: [
      "Durable, low-maintenance equipment for high-traffic use",
      "Inclusive layouts suitable for all ages and abilities",
      "Compliant flooring and storage solutions",
    ],
  },
];

export function getFitout(slug: string) {
  return fitouts.find((f) => f.slug === slug);
}
