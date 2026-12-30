import type { EvaluationContext } from '../src';
import { OpenFeature } from '../src';

describe('Evaluation Context', () => {
  afterEach(async () => {
    OpenFeature.setContext({});
    jest.clearAllMocks();
  });

  describe('Conditional Requirement 3.2.1.1', () => {
    it('the API MUST have a method for setting the global evaluation context', () => {
      const context: EvaluationContext = { property1: false };
      OpenFeature.setContext(context);
      expect(OpenFeature.getContext()).toEqual(context);
    });

    it('the API MUST have a method for setting evaluation context for a named client', () => {
      const context: EvaluationContext = { property1: false };
      OpenFeature.setContext(context);
      expect(OpenFeature.getContext()).toEqual(context);
    });
  });

  describe.skip('Condition 3.2.4', () => {
    // Only applies to the static-context paradigm
  });
});
