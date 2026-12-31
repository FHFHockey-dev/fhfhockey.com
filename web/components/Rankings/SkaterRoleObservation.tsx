import { createContext, useContext } from "react";
import type { PlayerMatrixRow } from "lib/rankings/playerMatrix";

import type { RolePageObservation } from "lib/rankings/skaterRoleObservationRead";

export const ServedRoleObservation = createContext<RolePageObservation | undefined>(undefined);

export default function SkaterRoleObservation({row, fact=false}:{row:PlayerMatrixRow;fact?:boolean}) {
  const served = useContext(ServedRoleObservation);
  const line = served?.lines.find(item => item.skater === row.entity.id && item.team === row.team.id);
  if (!line) return null;
  return fact ? <dd>{line.text}</dd> : <span style={{ whiteSpace: "normal" }}>{line.text}</span>;
}
