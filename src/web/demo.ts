import { tvdbSeries } from "./tvdb.js";
import { sleep } from "../util/sleep.js";
import type { DemoCatalog, Media } from "./types.js";

// A fixed snapshot for local previews. No service credentials or live lookups.
const titles: Media[] = [
  {
    id: "movie:693134", kind: "movie", title: "Dune: Part Two", year: 2024,
    genres: ["Sci-Fi", "Adventure", "Action"], runtime: 166, rating: 8.2,
    poster: "https://image.tmdb.org/t/p/w500/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg",
    backdrop: "https://image.tmdb.org/t/p/w1280/87IVlclAfWL6mdicU1DDuxdwXwe.jpg",
    overview: "Paul Atreides joins Chani and the Fremen in a fight to reclaim Arrakis. As his power grows, so does the threat of a future only he can see."
  },
  {
    id: "show:371980", kind: "show", title: "Severance", year: 2022,
    genres: ["Sci-Fi", "Mystery", "Drama"], seasons: [1, 2], rating: 8.4,
    poster: "https://image.tmdb.org/t/p/w500/lFf6LLrQjYldcZItzOkGmMMigP7.jpg",
    backdrop: "https://image.tmdb.org/t/p/w1280/9xDCTGhEWpz206PCiimRGmK67rV.jpg",
    overview: "At Lumon, Mark and his colleagues have separate memories at work and at home. A visit from a stranger makes him question what happens on the other side of the elevator."
  },
  {
    id: "movie:157336", kind: "movie", title: "Interstellar", year: 2014,
    genres: ["Sci-Fi", "Adventure", "Drama"], runtime: 169, rating: 8.5,
    poster: "https://image.tmdb.org/t/p/w500/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg",
    backdrop: "https://image.tmdb.org/t/p/w1280/vgnoBSVzWAV9sNQUORaDGvDp7wx.jpg",
    overview: "With Earth running out of food, a former pilot leaves his family to search for a new home beyond a wormhole near Saturn."
  },
  {
    id: "show:392256", kind: "show", title: "The Last of Us", year: 2023,
    genres: ["Drama", "Adventure", "Sci-Fi"], seasons: [1, 2], rating: 8.5,
    poster: "https://image.tmdb.org/t/p/w500/uKvVjHNqB5VmOrdxqAt2F7J78ED.jpg",
    backdrop: "https://image.tmdb.org/t/p/w1280/uDgy6hyPd82kOHh6I95FLtLnj6p.jpg",
    overview: "Twenty years after a fungal outbreak, Joel agrees to escort a teenager named Ellie across the ruins of the United States."
  },
  {
    id: "movie:414906", kind: "movie", title: "The Batman", year: 2022,
    genres: ["Action", "Crime", "Mystery"], runtime: 177, rating: 7.7,
    poster: "https://image.tmdb.org/t/p/w500/74xTEgt7R36Fpooo50r9T25onhq.jpg",
    overview: "A killer leaves a trail of riddles through Gotham, leading Batman into the private lives of the city’s most powerful families."
  },
  {
    id: "show:392573", kind: "show", title: "Shōgun", year: 2024,
    genres: ["Drama", "History"], seasons: [1], rating: 8.5,
    poster: "https://image.tmdb.org/t/p/w500/7O4iVfOMQmdCSxhOg1WnzG1AgYT.jpg",
    overview: "An English pilot washes ashore in Japan in 1600. A translator brings him into the orbit of Lord Toranaga just as his rivals close in."
  },
  {
    id: "movie:1184918", kind: "movie", title: "The Wild Robot", year: 2024,
    genres: ["Animation", "Family", "Adventure"], runtime: 102, rating: 8.3,
    poster: "https://image.tmdb.org/t/p/w500/wTnV3PCVW5O92JMrFvvrRcV39RU.jpg",
    overview: "A robot stranded on an island takes on an unexpected job when a newly hatched gosling decides she’s his mother."
  },
  {
    id: "show:416744", kind: "show", title: "Fallout", year: 2024,
    genres: ["Sci-Fi", "Adventure", "Action"], seasons: [1, 2], rating: 8.1,
    poster: "https://image.tmdb.org/t/p/w500/t1s0O5Ysy9YhLFLiKgimhFQZBiu.jpg",
    overview: "Lucy leaves the safety of her underground vault to find her father in a wasteland full of strange creatures and stranger people."
  },
  {
    id: "movie:872585", kind: "movie", title: "Oppenheimer", year: 2023,
    genres: ["Drama", "History"], runtime: 181, rating: 8.1,
    poster: "https://image.tmdb.org/t/p/w500/8Gxv8gSFCU0XGDykEGv7zR1n2ua.jpg",
    overview: "Physicist J. Robert Oppenheimer gathers a team in the New Mexico desert to build the first atomic bomb."
  },
  {
    id: "show:403245", kind: "show", title: "Silo", year: 2023,
    genres: ["Sci-Fi", "Drama", "Mystery"], seasons: [1, 2], rating: 8.1,
    poster: "https://image.tmdb.org/t/p/w500/zBx1X06G1OlndbXTCZI13FECNz2.jpg",
    overview: "A mechanic investigating a death in an underground city finds cracks in the story everyone has been told about the world outside."
  },
  {
    id: "movie:569094", kind: "movie", title: "Spider-Man: Across the Spider-Verse", year: 2023,
    genres: ["Animation", "Action", "Adventure"], runtime: 140, rating: 8.4,
    poster: "https://image.tmdb.org/t/p/w500/8Vt6mWEReuy4Of61Lnj5Xj704m8.jpg",
    overview: "Miles Morales meets a whole society of Spider-People and discovers they have very different ideas about who he can save."
  },
  {
    id: "show:371028", kind: "show", title: "Arcane", year: 2021,
    genres: ["Animation", "Fantasy", "Action"], seasons: [1, 2], rating: 8.8,
    poster: "https://image.tmdb.org/t/p/w500/fqldf2t8ztc9aiwn3k6mlX3tvRT.jpg",
    overview: "A failed heist drives two sisters apart as the wealthy city of Piltover and the streets of Zaun edge closer to war."
  },
  {
    id: "movie:438631", kind: "movie", title: "Dune", year: 2021,
    genres: ["Sci-Fi", "Adventure"], runtime: 155, rating: 7.8,
    poster: "https://image.tmdb.org/t/p/w500/d5NXSklXo0qyIYkgV94XAgMIckC.jpg",
    overview: "House Atreides accepts stewardship of a desert planet that supplies the most valuable resource in the universe."
  },
  {
    id: "show:305288", kind: "show", title: "Stranger Things", year: 2016,
    genres: ["Sci-Fi", "Mystery", "Horror"], seasons: [1, 2, 3, 4, 5], rating: 8.6,
    poster: "https://image.tmdb.org/t/p/w500/49WJfeN0moxb9IPfGn8AIqMGskD.jpg",
    overview: "The search for a boy who disappears on his way home draws a group of friends into a secret experiment in small-town Indiana."
  },
  {
    id: "movie:346698", kind: "movie", title: "Barbie", year: 2023,
    genres: ["Comedy", "Fantasy"], runtime: 114, rating: 6.9,
    poster: "https://image.tmdb.org/t/p/w500/iuFNMS8U5cb6xfzi51Dbkovj7vM.jpg",
    overview: "A perfect day in Barbie Land goes off script, sending Barbie and Ken on a trip to Los Angeles."
  },
  {
    id: "show:81189", kind: "show", title: "Breaking Bad", year: 2008,
    genres: ["Crime", "Drama"], seasons: [1, 2, 3, 4, 5], rating: 8.9,
    poster: "https://image.tmdb.org/t/p/w500/ggFHVNu6YYI5L9pCfOacjizRGt.jpg",
    overview: "After a cancer diagnosis, a chemistry teacher teams up with a former student to make money in the drug trade."
  },
  {
    id: "movie:27205", kind: "movie", title: "Inception", year: 2010, inLibrary: true,
    genres: ["Sci-Fi", "Thriller", "Action"], runtime: 148, rating: 8.4,
    poster: "https://image.tmdb.org/t/p/w500/oYuLEt3zVCKq57qu2F8dT7NIa6f.jpg",
    overview: "A thief who steals secrets from dreams takes on a job that requires planting an idea inside someone else’s mind."
  },
  {
    id: "show:361753", kind: "show", title: "The Mandalorian", year: 2019, inLibrary: true,
    genres: ["Sci-Fi", "Adventure", "Action"], seasons: [1, 2, 3], rating: 8.4,
    poster: "https://image.tmdb.org/t/p/w500/sWgBv7LV2PRoQgkxwlibdGXKz1S.jpg",
    overview: "A bounty hunter working on the fringes of the galaxy upends his life to protect a child with mysterious powers."
  },
  {
    id: "movie:496243", kind: "movie", title: "Parasite", year: 2019, inLibrary: true,
    genres: ["Thriller", "Drama"], runtime: 133, rating: 8.5,
    poster: "https://image.tmdb.org/t/p/w500/7IiTTgloJzvGI1TAYymCfbfl3vT.jpg",
    overview: "One tutoring job gives the Kim family a foothold in a wealthy household where every room seems to hold a secret."
  },
  {
    id: "show:73244", kind: "show", title: "The Office", year: 2005, inLibrary: true,
    genres: ["Comedy"], seasons: [1, 2, 3, 4, 5, 6, 7, 8, 9], rating: 8.6,
    poster: "https://image.tmdb.org/t/p/w500/qWnJzyZhyy74gjpSjIXWmuk0ifX.jpg",
    overview: "A documentary crew follows the staff of a paper company’s Scranton branch through office romances, pranks and endless meetings."
  },
  {
    id: "movie:335984", kind: "movie", title: "Blade Runner 2049", year: 2017, inLibrary: true,
    genres: ["Sci-Fi", "Drama", "Mystery"], runtime: 164, rating: 7.6,
    poster: "https://image.tmdb.org/t/p/w500/gajva2L0rPYkEWjzgFlBXCAVBE5.jpg",
    overview: "A discovery on a remote farm leads Officer K to search for a blade runner who vanished thirty years earlier."
  },
  {
    id: "show:121361", kind: "show", title: "Game of Thrones", year: 2011, inLibrary: true,
    genres: ["Fantasy", "Drama", "Adventure"], seasons: [1, 2, 3, 4, 5, 6, 7, 8], rating: 8.5,
    poster: "https://image.tmdb.org/t/p/w500/1XS1oqL89opfnbLl8WnZY1O1uJx.jpg",
    overview: "Rival houses fight for the Iron Throne as an ancient danger stirs beyond the northern border of Westeros."
  },
  {
    id: "movie:329865", kind: "movie", title: "Arrival", year: 2016, inLibrary: true,
    genres: ["Sci-Fi", "Drama", "Mystery"], runtime: 116, rating: 7.6,
    poster: "https://image.tmdb.org/t/p/w500/x2FJsf1ElAgr63Y3PNPtJrcmpoe.jpg",
    overview: "When twelve spacecraft appear around the world, a linguist must find a way to ask their occupants why they came."
  },
  {
    id: "movie:603", kind: "movie", title: "The Matrix", year: 1999, inLibrary: true,
    genres: ["Sci-Fi", "Action"], runtime: 136, rating: 8.2,
    poster: "https://image.tmdb.org/t/p/w500/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg",
    overview: "A hacker takes a stranger’s offer to learn the truth about a world he has always suspected is an illusion."
  }
];

function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function createDemoCatalog(): DemoCatalog {
  return {
    qualities: { movie: ["1080p", "720p", "2160p"], show: ["1080p", "720p", "2160p"] },
    async browse() {
      return titles;
    },
    async search(query) {
      const id = tvdbSeries(query);
      if (id) {
        const media = await this.resolve(id);
        return media ? [media] : [];
      }
      const term = normalize(query);
      return term ? titles.filter(item => normalize(`${item.title} ${item.year}`).includes(term)) : [];
    },
    async resolve(id) {
      return titles.find(item => item.id === id);
    },
    async request({ id }) {
      const item = titles.find(title => title.id === id);
      if (!item) throw new Error("Unknown demo title.");
      await sleep(1500);
      if (item.inLibrary) return { status: "already_exists", message: "Already in the demo library." };
      return { status: "found", message: "Simulated request complete. No files were downloaded." };
    }
  };
}
