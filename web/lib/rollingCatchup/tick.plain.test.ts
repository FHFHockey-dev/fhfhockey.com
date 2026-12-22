// @vitest-environment node
import { defineTickSuite } from "./__fixtures__/tickSuite";

defineTickSuite("the catch-up tick, without the stamp-integrity triggers", false);
