import { TOPIC_CATEGORIES, type TopicCategory } from "../types/topic";

interface Props {
  selected: TopicCategory | "全部";
  onChange: (category: TopicCategory | "全部") => void;
}

const ALL_OPTIONS: Array<TopicCategory | "全部"> = ["全部", ...TOPIC_CATEGORIES];

export function CategoryFilters({ selected, onChange }: Props) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {ALL_OPTIONS.map((cat) => {
        const active = selected === cat;
        return (
          <button
            key={cat}
            type="button"
            onClick={() => onChange(cat)}
            className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-colors ${
              active
                ? "bg-[#FF7545] text-white shadow-[0_2px_8px_rgba(255,117,69,0.28)]"
                : "border border-[#E9E6E0] bg-white text-[#525866] hover:border-[#D5D0C7] hover:text-[#17191D]"
            }`}
          >
            {cat}
          </button>
        );
      })}
    </div>
  );
}
