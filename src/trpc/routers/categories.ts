import { z } from 'zod';
import { baseProcedure, createTRPCRouter } from '../init';

export const categoriesRouter = createTRPCRouter({
  list: baseProcedure
    .input(
      z
        .object({
          limit: z.number().min(1).max(200).optional().default(100),
        })
        .optional(),
    )
    .query(async ({ ctx, input }) => {
      const result = await ctx.payload.find({
        collection: 'categories',
        limit: input?.limit ?? 100,
        sort: 'name',
        depth: 0,
      });

      return {
        categories: result.docs,
        totalDocs: result.totalDocs,
      };
    }),
});
