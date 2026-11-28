// Registers the custom field and block definitions with Blockly. Idempotent (safe with HMR and
// multiple editors) and works headless (no DOM needed), so tests can load workspaces too.

import * as Blockly from "blockly";
import { BLOCK_DEFINITIONS, POINTS_UNIT_EXTENSION } from "../definitions";
import { FieldPst } from "./field-pst";

let registered = false;

export function registerBlocks(): void {
  if (registered) return;
  registered = true;

  if (Blockly.registry.hasItem(Blockly.registry.Type.FIELD, "field_pst")) Blockly.fieldRegistry.unregister("field_pst");
  Blockly.fieldRegistry.register("field_pst", FieldPst);

  if (Blockly.Extensions.isRegistered(POINTS_UNIT_EXTENSION)) Blockly.Extensions.unregister(POINTS_UNIT_EXTENSION);
  Blockly.Extensions.register(POINTS_UNIT_EXTENSION, pointsUnit);

  for (const def of BLOCK_DEFINITIONS) delete Blockly.Blocks[def.type];
  Blockly.common.defineBlocks(Blockly.common.createBlockDefinitionsFromJsonArray(BLOCK_DEFINITIONS as unknown as object[]));
}

/**
 * "add 1 point", "add 10 points": keeps the UNIT label in step with the number in VALUE. The label
 * is not saved and its change is no edit, so it is updated with events off (no undo step).
 */
function pointsUnit(this: Blockly.Block): void {
  const update = (): void => {
    const field = this.getField("UNIT");
    if (!field) return;
    const amount = this.getInputTargetBlock("VALUE");
    const n = amount?.type === "math_number" ? Number(amount.getFieldValue("NUM")) : NaN;
    const text = Math.abs(n) === 1 ? "point" : "points";
    if (field.getValue() === text) return;
    Blockly.Events.disable();
    try {
      field.setValue(text);
    } finally {
      Blockly.Events.enable();
    }
  };
  this.setOnChange(update);
}

export { Blockly };
