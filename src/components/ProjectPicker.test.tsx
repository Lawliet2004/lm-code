import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProjectPicker } from './ProjectPicker';
import type { Project } from '../lib/types';

const PROJECTS: Project[] = [
  { id: 'p1', name: 'Desktop', path: '/home/user/Desktop' },
  { id: 'p2', name: 'dynavec', path: '/home/user/Projects/dynavec' },
  { id: 'p3', name: 'lmCode', path: '/home/user/Projects/lmCode' },
];

describe('ProjectPicker', () => {
  it('shows the full path for duplicate folder names and explicitly identifies detached chats', () => {
    const projects = [...PROJECTS, { id: 'other', name: 'Desktop', path: '/other/Desktop' }];
    const { rerender } = render(<ProjectPicker projects={projects} activeProjectId="other"
      projectName="Desktop" projectPath="/other/Desktop" onSelectProject={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '/other/Desktop' }));
    expect(screen.getByLabelText('Current workspace')).toHaveTextContent('/other/Desktop');
    rerender(<ProjectPicker projects={projects} activeProjectId={null} onSelectProject={vi.fn()} />);
    expect(screen.getByLabelText('Current workspace')).toHaveTextContent('No project folder attached');
  });

  it('opens the project dropdown instead of launching the folder picker directly', () => {
    const onChooseProject = vi.fn().mockResolvedValue(true);
    const onSelectProject = vi.fn();

    render(
      <ProjectPicker
        projects={PROJECTS}
        activeProjectId="p1"
        projectName="Desktop"
        projectPath="/home/user/Desktop"
        onSelectProject={onSelectProject}
        onChooseProject={onChooseProject}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Desktop' }));

    expect(onChooseProject).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Select project' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Search Projects')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Desktop' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: 'dynavec' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('button', { name: 'New Project' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'No Project' })).toBeInTheDocument();
  });

  it('filters projects via Search Projects and selects a project on click', () => {
    const onSelectProject = vi.fn();

    render(
      <ProjectPicker
        projects={PROJECTS}
        activeProjectId="p1"
        projectName="Desktop"
        projectPath="/home/user/Desktop"
        onSelectProject={onSelectProject}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Desktop' }));
    const search = screen.getByPlaceholderText('Search Projects');
    fireEvent.change(search, { target: { value: 'dyna' } });

    expect(screen.getByRole('option', { name: 'dynavec' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Desktop' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: 'dynavec' }));
    expect(onSelectProject).toHaveBeenCalledWith('p2');
    expect(screen.queryByRole('dialog', { name: 'Select project' })).not.toBeInTheDocument();
  });

  it('selects No Project by calling onSelectProject(null)', () => {
    const onSelectProject = vi.fn();

    render(
      <ProjectPicker
        projects={PROJECTS}
        activeProjectId="p1"
        projectName="Desktop"
        projectPath="/home/user/Desktop"
        onSelectProject={onSelectProject}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Desktop' }));
    fireEvent.click(screen.getByRole('button', { name: 'No Project' }));

    expect(onSelectProject).toHaveBeenCalledWith(null);
    expect(screen.queryByRole('dialog', { name: 'Select project' })).not.toBeInTheDocument();
  });

  it('opens Select Folder(s) modal from New Project, adds folder, and supports Skip', async () => {
    const onChooseProject = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    render(
      <ProjectPicker
        projects={PROJECTS}
        activeProjectId="p1"
        projectName="Desktop"
        projectPath="/home/user/Desktop"
        onSelectProject={vi.fn()}
        onChooseProject={onChooseProject}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Desktop' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Project' }));

    expect(screen.queryByRole('dialog', { name: 'Select project' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Select Folder(s)' })).toBeInTheDocument();

    // Cancelled OS dialog keeps the modal open
    fireEvent.click(screen.getByRole('button', { name: 'Add Folder' }));
    await waitFor(() => expect(onChooseProject).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('dialog', { name: 'Select Folder(s)' })).toBeInTheDocument();

    // Selecting a folder closes the modal
    fireEvent.click(screen.getByRole('button', { name: 'Add Folder' }));
    await waitFor(() => expect(onChooseProject).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Select Folder(s)' })).not.toBeInTheDocument();
    });

    // Skip closes the modal without calling onChooseProject
    fireEvent.click(screen.getByRole('button', { name: 'Desktop' }));
    fireEvent.click(screen.getByRole('button', { name: 'New Project' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(screen.queryByRole('dialog', { name: 'Select Folder(s)' })).not.toBeInTheDocument();
    expect(onChooseProject).toHaveBeenCalledTimes(2);
  });
});
