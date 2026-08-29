import { z } from 'zod';
import { baseProcedure, createTRPCRouter } from '../init';
import { getPayload } from 'payload';
import config from '@payload-config';

// Helper to get vendor ID from session
async function getVendorIdFromSession(ctx: any): Promise<string | null> {
  try {
    const payload = ctx.payload || await getPayload({ config });
    const { user } = await payload.auth({ headers: ctx.headers });
    
    if (!user) return null;
    
    const vendorsResult = await payload.find({
      collection: 'vendors',
      where: { user: { equals: user.id } },
      limit: 1,
    });
    
    return vendorsResult.docs[0]?.id || null;
  } catch {
    return null;
  }
}

// Accepts either a category id or a category slug, and returns the id
async function resolveCategoryId(ctx: any, category: string): Promise<string | null> {
  if (/^[0-9a-fA-F]{24}$/.test(category)) return category;

  const result = await ctx.payload.find({
    collection: 'categories',
    where: { slug: { equals: category } },
    limit: 1,
    depth: 0,
  });

  return result.docs[0]?.id ?? null;
}

export const vendorsRouter = createTRPCRouter({
  list: baseProcedure
    .input(
      z.object({
        limit: z.number().min(1).max(100).optional().default(20),
        page: z.number().min(1).optional().default(1),
        verified: z.boolean().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where: Record<string, unknown> = {};
      if (input.verified !== undefined) {
        where.verifiedSupplier = { equals: input.verified };
      }

      const result = await ctx.payload.find({
        collection: 'vendors',
        where: where as any,
        limit: input.limit,
        page: input.page,
        sort: '-createdAt',
      });

      return {
        vendors: result.docs,
        totalDocs: result.totalDocs,
        totalPages: result.totalPages,
        page: result.page,
      };
    }),

  getById: baseProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const vendor = await ctx.payload.findByID({
        collection: 'vendors',
        id: input.id,
      });
      return vendor;
    }),

  getByUser: baseProcedure
    .input(z.object({ userId: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await ctx.payload.find({
        collection: 'vendors',
        where: { user: { equals: input.userId } },
        limit: 1,
      });
      return result.docs[0] ?? null;
    }),

  marketplace: createTRPCRouter({
    list: baseProcedure
      .input(
        z.object({
          limit: z.number().min(1).max(100).optional().default(10),
          page: z.number().min(1).optional().default(1),
          verified: z.boolean().optional(),
          includeProducts: z.boolean().optional().default(true),
          search: z.string().optional(),
          location: z.string().optional(),
          category: z.string().optional(),
          sort: z.enum(['newest', 'verified', 'name']).optional().default('newest'),
        }),
      )
      .query(async ({ ctx, input }) => {
        const where: Record<string, unknown> = {};
        
        // Verified filter
        if (input.verified !== undefined) {
          where.verifiedSupplier = { equals: input.verified };
        }
        
        // Search filter (by company name)
        if (input.search) {
          where.companyName = { contains: input.search, options: 'i' };
        }
        
        // Location filter
        if (input.location) {
          where.factoryLocation = { contains: input.location, options: 'i' };
        }
        
        // Category filter (vendors tagged with the given category)
        if (input.category) {
          const categoryId = await resolveCategoryId(ctx, input.category);
          if (!categoryId) {
            return { vendors: [], totalDocs: 0, totalPages: 0, page: 1 };
          }
          where.categories = { in: [categoryId] };
        }
        
        // Determine sort order
        let sort: string;
        switch (input.sort) {
          case 'verified':
            sort = '-verifiedSupplier,-createdAt';
            break;
          case 'name':
            sort = 'companyName';
            break;
          case 'newest':
          default:
            sort = '-createdAt';
            break;
        }

        const result = await ctx.payload.find({
          collection: 'vendors',
          where: where as any,
          limit: input.limit,
          page: input.page,
          sort,
        });

        // If includeProducts is true, fetch products for each vendor
        if (input.includeProducts) {
          const vendorsWithProducts = await Promise.all(
            result.docs.map(async (vendor) => {
              const productsResult = await ctx.payload.find({
                collection: 'products',
                where: { supplier: { equals: vendor.id } },
                limit: 8, // Limit to 8 products per vendor for main page
                sort: '-createdAt',
              });
              return {
                ...vendor,
                products: productsResult.docs,
              };
            }),
          );
          return {
            vendors: vendorsWithProducts,
            totalDocs: result.totalDocs,
            totalPages: result.totalPages,
            page: result.page,
          };
        }

        return {
          vendors: result.docs,
          totalDocs: result.totalDocs,
          totalPages: result.totalPages,
          page: result.page,
        };
      }),

    getById: baseProcedure
      .input(z.object({ id: z.string() }))
      .query(async ({ ctx, input }) => {
        try {
          const vendor = await ctx.payload.findByID({
            collection: 'vendors',
            id: input.id,
          });

          if (!vendor) {
            throw new Error('Vendor not found');
          }

          // Fetch products for this vendor
          const productsResult = await ctx.payload.find({
            collection: 'products',
            where: { supplier: { equals: vendor.id } },
            limit: 100,
            sort: '-createdAt',
          });

          return {
            ...vendor,
            products: productsResult.docs,
          };
        } catch (error: any) {
          // Handle case where vendor doesn't exist
          // Payload throws errors with specific messages
          const errorMessage = error?.message || String(error);
          if (
            errorMessage.includes('not found') || 
            errorMessage.includes('No document') ||
            error?.status === 404 ||
            error?.statusCode === 404
          ) {
            throw new Error('Vendor not found');
          }
          // Re-throw other errors
          throw error;
        }
      }),
  }),

  analytics: createTRPCRouter({
    revenue: baseProcedure
      .input(
        z.object({
          startDate: z.string().optional(),
          endDate: z.string().optional(),
          groupBy: z.enum(['day', 'week', 'month']).optional().default('day'),
        }),
      )
      .query(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }
        // Get vendor's orders
        const where: Record<string, unknown> = {
          supplier: { equals: vendorId },
        };

        if (input.startDate || input.endDate) {
          where.createdAt = {} as any;
          if (input.startDate) {
            (where.createdAt as any).greaterThanEqual = input.startDate;
          }
          if (input.endDate) {
            (where.createdAt as any).lessThanEqual = input.endDate;
          }
        }

        const orders = await ctx.payload.find({
          collection: 'orders',
          where: where as any,
          limit: 1000,
          sort: 'createdAt',
        });

        // Group revenue by date
        const revenueByDate: Record<string, number> = {};
        let totalRevenue = 0;

        orders.docs.forEach((order: any) => {
          const orderDate = new Date(order.createdAt);
          let dateKey: string;

          if (input.groupBy === 'day') {
            dateKey = orderDate.toISOString().split('T')[0];
          } else if (input.groupBy === 'week') {
            const weekStart = new Date(orderDate);
            weekStart.setDate(orderDate.getDate() - orderDate.getDay());
            dateKey = weekStart.toISOString().split('T')[0];
          } else {
            dateKey = `${orderDate.getFullYear()}-${String(orderDate.getMonth() + 1).padStart(2, '0')}`;
          }

          if (!revenueByDate[dateKey]) {
            revenueByDate[dateKey] = 0;
          }
          revenueByDate[dateKey] += order.totalAmount || 0;
          totalRevenue += order.totalAmount || 0;
        });

        return {
          data: Object.entries(revenueByDate).map(([date, revenue]) => ({
            date,
            revenue,
          })),
          totalRevenue,
        };
      }),

    orderStats: baseProcedure
      .input(
        z.object({
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        }),
      )
      .query(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }
        const where: Record<string, unknown> = {
          supplier: { equals: vendorId },
        };

        if (input.startDate || input.endDate) {
          where.createdAt = {} as any;
          if (input.startDate) {
            (where.createdAt as any).greaterThanEqual = input.startDate;
          }
          if (input.endDate) {
            (where.createdAt as any).lessThanEqual = input.endDate;
          }
        }

        const orders = await ctx.payload.find({
          collection: 'orders',
          where: where as any,
          limit: 1000,
        });

        const totalOrders = orders.totalDocs;
        const totalRevenue = orders.docs.reduce((sum: number, order: any) => sum + (order.totalAmount || 0), 0);
        const averageOrderValue = totalOrders > 0 ? totalRevenue / totalOrders : 0;

        // Count orders by status
        const ordersByStatus: Record<string, number> = {};
        orders.docs.forEach((order: any) => {
          const status = order.status || 'pending';
          ordersByStatus[status] = (ordersByStatus[status] || 0) + 1;
        });

        return {
          totalOrders,
          totalRevenue,
          averageOrderValue,
          ordersByStatus,
        };
      }),

    productPerformance: baseProcedure
      .input(
        z.object({
          startDate: z.string().optional(),
          endDate: z.string().optional(),
          limit: z.number().optional().default(10),
        }),
      )
      .query(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }
        const where: Record<string, unknown> = {
          supplier: { equals: vendorId },
        };

        if (input.startDate || input.endDate) {
          where.createdAt = {} as any;
          if (input.startDate) {
            (where.createdAt as any).greaterThanEqual = input.startDate;
          }
          if (input.endDate) {
            (where.createdAt as any).lessThanEqual = input.endDate;
          }
        }

        const orders = await ctx.payload.find({
          collection: 'orders',
          where: where as any,
          limit: 1000,
        });

        // Aggregate product performance
        const productStats: Record<string, { name: string; salesCount: number; revenue: number }> = {};

        orders.docs.forEach((order: any) => {
          if (order.products && Array.isArray(order.products)) {
            order.products.forEach((item: any) => {
              const productId = typeof item.product === 'string' ? item.product : item.product?.id;
              if (productId) {
                if (!productStats[productId]) {
                  productStats[productId] = {
                    name: item.product?.title || `Product ${productId}`,
                    salesCount: 0,
                    revenue: 0,
                  };
                }
                productStats[productId].salesCount += item.quantity || 0;
                productStats[productId].revenue += item.totalPrice || 0;
              }
            });
          }
        });

        // Get product names
        const productIds = Object.keys(productStats);
        if (productIds.length > 0) {
          const products = await ctx.payload.find({
            collection: 'products',
            where: { id: { in: productIds } },
            limit: 1000,
          });

          products.docs.forEach((product: any) => {
            if (productStats[product.id]) {
              productStats[product.id].name = product.title || product.name || `Product ${product.id}`;
            }
          });
        }

        // Sort by revenue and limit
        const sortedProducts = Object.entries(productStats)
          .map(([id, stats]) => ({ id, ...stats }))
          .sort((a, b) => b.revenue - a.revenue)
          .slice(0, input.limit);

        return sortedProducts;
      }),

    rfqStats: baseProcedure
      .input(
        z.object({
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        }),
      )
      .query(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }
        // Get vendor's products to find matching RFQs
        const vendorProducts = await ctx.payload.find({
          collection: 'products',
          where: { supplier: { equals: vendorId } },
          limit: 1000,
        });

        const productIds = vendorProducts.docs.map((p: any) => p.id);

        // Get RFQs that match vendor's product categories
        const rfqWhere: Record<string, unknown> = {
          isPublic: { equals: true },
        };

        if (input.startDate || input.endDate) {
          rfqWhere.createdAt = {} as any;
          if (input.startDate) {
            (rfqWhere.createdAt as any).greaterThanEqual = input.startDate;
          }
          if (input.endDate) {
            (rfqWhere.createdAt as any).lessThanEqual = input.endDate;
          }
        }

        const rfqs = await ctx.payload.find({
          collection: 'rfqs',
          where: rfqWhere as any,
          limit: 1000,
        });

        // Get quotes submitted by this vendor
        const quotesWhere: Record<string, unknown> = {
          supplier: { equals: vendorId },
        };

        if (input.startDate || input.endDate) {
          quotesWhere.submittedAt = {} as any;
          if (input.startDate) {
            (quotesWhere.submittedAt as any).greaterThanEqual = input.startDate;
          }
          if (input.endDate) {
            (quotesWhere.submittedAt as any).lessThanEqual = input.endDate;
          }
        }

        const quotes = await ctx.payload.find({
          collection: 'quotes',
          where: quotesWhere as any,
          limit: 1000,
        });

        const totalRFQs = rfqs.totalDocs;
        const quotesSubmitted = quotes.totalDocs;
        const quotesAccepted = quotes.docs.filter((q: any) => q.status === 'accepted').length;
        const averageQuoteValue = quotes.totalDocs > 0
          ? quotes.docs.reduce((sum: number, q: any) => sum + (q.totalPrice || 0), 0) / quotes.totalDocs
          : 0;

        return {
          totalRFQs,
          quotesSubmitted,
          quotesAccepted,
          quoteAcceptanceRate: quotesSubmitted > 0 ? (quotesAccepted / quotesSubmitted) * 100 : 0,
          averageQuoteValue,
        };
      }),

    inquiryStats: baseProcedure
      .input(
        z.object({
          startDate: z.string().optional(),
          endDate: z.string().optional(),
        }),
      )
      .query(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }
        // Get vendor's products
        const vendorProducts = await ctx.payload.find({
          collection: 'products',
          where: { supplier: { equals: vendorId } },
          limit: 1000,
        });

        const productIds = vendorProducts.docs.map((p: any) => p.id);

        // Get inquiries for vendor's products
        const where: Record<string, unknown> = {
          product: { in: productIds },
        };

        if (input.startDate || input.endDate) {
          where.createdAt = {} as any;
          if (input.startDate) {
            (where.createdAt as any).greaterThanEqual = input.startDate;
          }
          if (input.endDate) {
            (where.createdAt as any).lessThanEqual = input.endDate;
          }
        }

        const inquiries = await ctx.payload.find({
          collection: 'inquiries',
          where: where as any,
          limit: 1000,
        });

        const totalInquiries = inquiries.totalDocs;

        // Calculate average response time (if messages exist)
        let totalResponseTime = 0;
        let respondedCount = 0;

        inquiries.docs.forEach((inquiry: any) => {
          if (inquiry.messages && Array.isArray(inquiry.messages) && inquiry.messages.length > 1) {
            const firstMessage = inquiry.messages[0];
            const firstReply = inquiry.messages.find((m: any) => m.sender !== firstMessage.sender);
            if (firstReply && firstMessage.createdAt && firstReply.createdAt) {
              const responseTime = new Date(firstReply.createdAt).getTime() - new Date(firstMessage.createdAt).getTime();
              totalResponseTime += responseTime;
              respondedCount++;
            }
          }
        });

        const averageResponseTime = respondedCount > 0 ? totalResponseTime / respondedCount : 0;

        // Count by status
        const inquiriesByStatus: Record<string, number> = {};
        inquiries.docs.forEach((inquiry: any) => {
          const status = inquiry.status || 'new';
          inquiriesByStatus[status] = (inquiriesByStatus[status] || 0) + 1;
        });

        return {
          totalInquiries,
          averageResponseTime: averageResponseTime / (1000 * 60 * 60), // Convert to hours
          inquiriesByStatus,
        };
      }),
  }),

  products: createTRPCRouter({
    create: baseProcedure
      .input(
        z.object({
          title: z.string().min(1),
          description: z.string().optional(),
          category: z.string().optional(),
          unitPrice: z.number().min(0),
          moq: z.number().int().min(1),
          sku: z.string().optional(),
          images: z.array(z.string()).optional(),
          bulkPricingTiers: z.array(z.object({
            minQuantity: z.number(),
            price: z.number(),
            unit: z.string(),
          })).optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }

        const product = await ctx.payload.create({
          collection: 'products',
          data: {
            ...input,
            supplier: vendorId,
            isPrivate: true, // Default to draft
            isArchived: false,
          } as any,
        });

        return product;
      }),

    update: baseProcedure
      .input(
        z.object({
          id: z.string(),
          title: z.string().min(1).optional(),
          description: z.string().optional(),
          category: z.string().optional(),
          unitPrice: z.number().min(0).optional(),
          moq: z.number().int().min(1).optional(),
          sku: z.string().optional(),
          images: z.array(z.string()).optional(),
          bulkPricingTiers: z.array(z.object({
            minQuantity: z.number(),
            price: z.number(),
            unit: z.string(),
          })).optional(),
          isPrivate: z.boolean().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }

        // Verify product belongs to vendor
        const existingProduct = await ctx.payload.findByID({
          collection: 'products',
          id: input.id,
        });

        if (!existingProduct) {
          throw new Error('Product not found');
        }

        const supplierId = typeof existingProduct.supplier === 'string' 
          ? existingProduct.supplier 
          : (existingProduct.supplier as any)?.id;

        if (supplierId !== vendorId) {
          throw new Error('You do not have permission to update this product');
        }

        const { id, ...updateData } = input;
        const product = await ctx.payload.update({
          collection: 'products',
          id,
          data: updateData as any,
        });

        return product;
      }),

    delete: baseProcedure
      .input(z.object({ id: z.string() }))
      .mutation(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }

        // Verify product belongs to vendor
        const existingProduct = await ctx.payload.findByID({
          collection: 'products',
          id: input.id,
        });

        if (!existingProduct) {
          throw new Error('Product not found');
        }

        const supplierId = typeof existingProduct.supplier === 'string' 
          ? existingProduct.supplier 
          : (existingProduct.supplier as any)?.id;

        if (supplierId !== vendorId) {
          throw new Error('You do not have permission to delete this product');
        }

        // Soft delete by setting isArchived to true
        await ctx.payload.update({
          collection: 'products',
          id: input.id,
          data: { isArchived: true } as any,
        });

        return { success: true };
      }),

    bulkUpdate: baseProcedure
      .input(
        z.object({
          productIds: z.array(z.string()),
          action: z.enum(['publish', 'archive', 'delete']),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }

        // Verify all products belong to vendor
        const products = await ctx.payload.find({
          collection: 'products',
          where: { id: { in: input.productIds } },
          limit: 1000,
        });

        const invalidProducts = products.docs.filter((product: any) => {
          const supplierId = typeof product.supplier === 'string' 
            ? product.supplier 
            : (product.supplier as any)?.id;
          return supplierId !== vendorId;
        });

        if (invalidProducts.length > 0) {
          throw new Error('Some products do not belong to you');
        }

        // Perform bulk action
        const updateData: any = {};
        if (input.action === 'publish') {
          updateData.isPrivate = false;
        } else if (input.action === 'archive') {
          updateData.isArchived = true;
        }

        const results = await Promise.all(
          input.productIds.map(async (id) => {
            if (input.action === 'delete') {
              await ctx.payload.update({
                collection: 'products',
                id,
                data: { isArchived: true } as any,
              });
            } else {
              await ctx.payload.update({
                collection: 'products',
                id,
                data: updateData,
              });
            }
            return { id, success: true };
          })
        );

        return { results, success: results.length };
      }),
  }),

  rfqs: createTRPCRouter({
    list: baseProcedure
      .input(
        z.object({
          limit: z.number().min(1).max(100).optional().default(20),
          page: z.number().min(1).optional().default(1),
          filter: z.enum(['all', 'matched', 'my_quotes']).optional().default('all'),
        }),
      )
      .query(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }

        // Get vendor's products to find matching RFQs
        const vendorProducts = await ctx.payload.find({
          collection: 'products',
          where: { supplier: { equals: vendorId } },
          limit: 1000,
        });

        const productIds = vendorProducts.docs.map((p: any) => p.id);
        const productCategories = vendorProducts.docs.map((p: any) => p.category).filter(Boolean);

        const where: Record<string, unknown> = {
          isPublic: { equals: true },
          status: { in: ['new', 'open'] },
        };

        // If filter is 'matched', only show RFQs that match vendor's product categories
        if (input.filter === 'matched' && productCategories.length > 0) {
          where.category = { in: productCategories };
        }

        // If filter is 'my_quotes', only show RFQs where vendor has submitted quotes
        if (input.filter === 'my_quotes') {
          const quotes = await ctx.payload.find({
            collection: 'quotes',
            where: { supplier: { equals: vendorId } },
            limit: 1000,
          });
          const rfqIds = quotes.docs.map((q: any) => {
            const rfqId = typeof q.rfq === 'string' ? q.rfq : (q.rfq as any)?.id;
            return rfqId;
          }).filter(Boolean);
          if (rfqIds.length > 0) {
            where.id = { in: rfqIds };
          } else {
            // No quotes, return empty result
            return {
              rfqs: [],
              totalDocs: 0,
              totalPages: 0,
              page: 1,
            };
          }
        }

        const result = await ctx.payload.find({
          collection: 'rfqs',
          where: where as any,
          limit: input.limit,
          page: input.page,
          sort: '-createdAt',
          depth: 2,
        });

        // For each RFQ, check if vendor has quoted
        const rfqsWithQuoteStatus = await Promise.all(
          result.docs.map(async (rfq: any) => {
            const quote = await ctx.payload.find({
              collection: 'quotes',
              where: {
                rfq: { equals: rfq.id },
                supplier: { equals: vendorId },
              },
              limit: 1,
            });
            return {
              ...rfq,
              hasQuoted: quote.docs.length > 0,
              quote: quote.docs[0] || null,
            };
          })
        );

        return {
          rfqs: rfqsWithQuoteStatus,
          totalDocs: result.totalDocs,
          totalPages: result.totalPages,
          page: result.page,
        };
      }),

    getById: baseProcedure
      .input(z.object({ id: z.string() }))
      .query(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }

        const rfq = await ctx.payload.findByID({
          collection: 'rfqs',
          id: input.id,
          depth: 2,
        });

        // Check if vendor has quoted
        const quote = await ctx.payload.find({
          collection: 'quotes',
          where: {
            rfq: { equals: rfq.id },
            supplier: { equals: vendorId },
          },
          limit: 1,
        });

        return {
          ...rfq,
          hasQuoted: quote.docs.length > 0,
          quote: quote.docs[0] || null,
        };
      }),

    submitQuote: baseProcedure
      .input(
        z.object({
          rfqId: z.string(),
          unitPrice: z.number().min(0),
          totalPrice: z.number().min(0),
          moq: z.number().int().min(1).optional(),
          leadTime: z.string().optional(),
          paymentTerms: z.string().optional(),
          deliveryTerms: z.string().optional(),
          notes: z.string().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }

        const quote = await ctx.payload.create({
          collection: 'quotes',
          data: {
            rfq: input.rfqId,
            supplier: vendorId,
            unitPrice: input.unitPrice,
            totalPrice: input.totalPrice,
            moq: input.moq,
            leadTime: input.leadTime,
            paymentTerms: input.paymentTerms,
            deliveryTerms: input.deliveryTerms,
            notes: input.notes,
            status: 'pending',
          } as any,
        });

        return quote;
      }),

    updateQuote: baseProcedure
      .input(
        z.object({
          quoteId: z.string(),
          unitPrice: z.number().min(0).optional(),
          totalPrice: z.number().min(0).optional(),
          moq: z.number().int().min(1).optional(),
          leadTime: z.string().optional(),
          paymentTerms: z.string().optional(),
          deliveryTerms: z.string().optional(),
          notes: z.string().optional(),
        }),
      )
      .mutation(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }

        // Verify quote belongs to vendor
        const existingQuote = await ctx.payload.findByID({
          collection: 'quotes',
          id: input.quoteId,
        });

        const supplierId = typeof existingQuote.supplier === 'string'
          ? existingQuote.supplier
          : (existingQuote.supplier as any)?.id;

        if (supplierId !== vendorId) {
          throw new Error('You do not have permission to update this quote');
        }

        // Check if RFQ is still open
        const rfqId = typeof existingQuote.rfq === 'string'
          ? existingQuote.rfq
          : (existingQuote.rfq as any)?.id;

        const rfq = await ctx.payload.findByID({
          collection: 'rfqs',
          id: rfqId,
        });

        if (rfq.status !== 'open') {
          throw new Error('Cannot update quote for a closed RFQ');
        }

        const { quoteId, ...updateData } = input;
        const quote = await ctx.payload.update({
          collection: 'quotes',
          id: quoteId,
          data: updateData as any,
        });

        return quote;
      }),

    withdrawQuote: baseProcedure
      .input(z.object({ quoteId: z.string() }))
      .mutation(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }

        // Verify quote belongs to vendor
        const existingQuote = await ctx.payload.findByID({
          collection: 'quotes',
          id: input.quoteId,
        });

        const supplierId = typeof existingQuote.supplier === 'string'
          ? existingQuote.supplier
          : (existingQuote.supplier as any)?.id;

        if (supplierId !== vendorId) {
          throw new Error('You do not have permission to withdraw this quote');
        }

        if (existingQuote.status === 'accepted') {
          throw new Error('Cannot withdraw an accepted quote');
        }

        // Soft delete by setting status to 'withdrawn' or delete
        await ctx.payload.update({
          collection: 'quotes',
          id: input.quoteId,
          data: { status: 'withdrawn' } as any,
        });

        return { success: true };
      }),

    getQuotes: baseProcedure
      .input(
        z.object({
          limit: z.number().min(1).max(100).optional().default(20),
          page: z.number().min(1).optional().default(1),
        }),
      )
      .query(async ({ ctx, input }) => {
        const vendorId = await getVendorIdFromSession(ctx);
        if (!vendorId) {
          throw new Error('Vendor not found. Please ensure you are logged in as a vendor.');
        }

        const result = await ctx.payload.find({
          collection: 'quotes',
          where: { supplier: { equals: vendorId } },
          limit: input.limit,
          page: input.page,
          sort: '-submittedAt',
          depth: 2,
        });

        return {
          quotes: result.docs,
          totalDocs: result.totalDocs,
          totalPages: result.totalPages,
          page: result.page,
        };
      }),
  }),
});
