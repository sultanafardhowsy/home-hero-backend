import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Service from '../models/Service';
import Provider from '../models/Provider';
import { PUBLIC_PROVIDER_USER_FIELDS, PRIVATE_PROVIDER_FIELDS, escapeRegex } from './providerController';

// GET /api/services  (public)
export const getServices = async (req: Request, res: Response): Promise<void> => {
  try {
    const filter: Record<string, unknown> = { isActive: { $ne: false } };
    if (req.query.category) filter.category = String(req.query.category);
    const services = await Service.find(filter).sort({ category: 1, name: 1 });
    res.json(services);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

// GET /api/services/:id/providers  (public) — available providers offering this service
export const getServiceProviders = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).json({ message: 'Invalid service id' });
      return;
    }
    const service = await Service.findById(req.params.id);
    if (!service) {
      res.status(404).json({ message: 'Service not found' });
      return;
    }

    const matchSkill = (value: string) => new RegExp(`^${escapeRegex(value)}$`, 'i');
    const providers = await Provider.find({
      availability: true,
      suspended: { $ne: true },
      skills: { $in: [matchSkill(service.category), matchSkill(service.name)] },
    })
      .select(PRIVATE_PROVIDER_FIELDS)
      .populate('user', PUBLIC_PROVIDER_USER_FIELDS)
      .sort({ plan: -1, rating: -1 }); // Pro providers first, then best rated

    res.json(providers);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

// POST /api/services  (admin)
export const createService = async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, category, description, image } = req.body;
    if (!name || !category || !description) {
      res.status(400).json({ message: 'name, category and description are required' });
      return;
    }
    const service = await Service.create({ name, category, description, image });
    res.status(201).json(service);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};

// PATCH /api/services/:id  (admin)
export const updateService = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(400).json({ message: 'Invalid service id' });
      return;
    }
    const update: Record<string, unknown> = {};
    for (const key of ['name', 'category', 'description', 'image', 'isActive']) {
      if (req.body[key] !== undefined) update[key] = req.body[key];
    }
    const service = await Service.findByIdAndUpdate(req.params.id, update, {
      returnDocument: 'after',
      runValidators: true,
    });
    if (!service) {
      res.status(404).json({ message: 'Service not found' });
      return;
    }
    res.json(service);
  } catch (error: any) {
    res.status(500).json({ message: error.message });
  }
};
