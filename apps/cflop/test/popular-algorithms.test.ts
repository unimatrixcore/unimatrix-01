import { describe, expect, it } from "vitest";
import { parseAlgorithm } from "@unimatrix/cube";

import { ALGORITHM_SETS } from "@/features/algorithms/algorithm-sets";
import selections from "../scripts/popular-algorithms.json";

const selectedCases: Record<string, { algorithm: string; votes: number }> = selections.cases;

function withoutAlignment(algorithm: string) {
  const moves = parseAlgorithm(algorithm);
  const firstMove = moves.findIndex((move) => move.face !== "U" && move.face !== "y");
  return moves.slice(firstMove);
}

describe("popular solving defaults", () => {
  it("uses the selected community algorithm for every case, allowing recognition alignment", () => {
    const cases = Object.values(ALGORITHM_SETS).flatMap((set) => set.cases);
    expect(Object.keys(selections.cases).sort()).toEqual(cases.map((entry) => entry.id).sort());

    for (const entry of cases) {
      const selected = selectedCases[entry.id];
      expect(selected, entry.id).toBeDefined();
      expect(withoutAlignment(entry.algorithms[0] ?? ""), entry.id).toEqual(
        withoutAlignment(selected?.algorithm ?? ""),
      );
    }
  });

  it("teaches the popular slice Ua and Jb-trigger Na instead of the old defaults", () => {
    expect(ALGORITHM_SETS.pll.cases.find((entry) => entry.id === "pll-ua")?.algorithms[0]).toBe(
      "M2 U M U2 M' U M2",
    );
    expect(ALGORITHM_SETS.pll.cases.find((entry) => entry.id === "pll-na")?.algorithms[0]).toBe(
      "R U R' U R U R' F' R U R' U' R' F R2 U' R' U2 R U' R'",
    );
  });
});
